"""Ask in the Team portal: lookups, confirmed changes, Undo and set-aside cards, with a stand-in for Claude.

  node tools/fake-claude.mjs PORT2
  ACS_ASK_TEST_URL=http://localhost:PORT2 ANTHROPIC_API_KEY=fake ATLCS_PREVIEW_DB=... ATLCS_PORT=PORT npm run preview
  ATLCS_TEST_URL=http://localhost:PORT ATLCS_PREVIEW_DB=... [ATLCS_TEST_SCREENSHOTS=dir] python3 tools/browser-team-ask.py [chromium|webkit ...]
"""
import os
import sqlite3
import sys
from datetime import datetime, timedelta
from pathlib import Path
from urllib.parse import urlsplit
from uuid import uuid4
from zoneinfo import ZoneInfo

from playwright.sync_api import expect, sync_playwright

ACS = os.environ['ATLCS_TEST_URL'].rstrip('/')
DB = Path(os.environ['ATLCS_PREVIEW_DB']).resolve()
SHOTS = os.environ.get('ATLCS_TEST_SCREENSHOTS')
assert urlsplit(ACS).hostname in ('localhost', '127.0.0.1')
assert DB.is_file()
BROWSER = """localStorage.setItem('atlcs:browser-setup-opt-out','1');
localStorage.setItem('atlcs:welcome-guide-seen','1');"""


def sql(query, *args):
    with sqlite3.connect(DB, timeout=10) as connection:
        return connection.execute(query, args).fetchall()


def register(playwright, name, role):
    api = playwright.request.new_context(base_url=ACS)
    email = uuid4().hex + '@example.test'
    result = api.post('/api/auth/register', data={'name': name, 'email': email, 'password': 'StaffFixturePassword123!'})
    assert result.ok, result.text()
    user = sql('SELECT user_id FROM accounts WHERE email=?', email)[0][0]
    if role == 'administrator':
        sql('INSERT INTO media_admins(user_id) VALUES(?)', user)
    elif role:
        sql('INSERT INTO account_roles(user_id,role) VALUES(?,?)', user, role)
    return api, user


def seed(playwright):
    admin, _ = register(playwright, 'Fixture administrator', 'administrator')
    today = (datetime.now(ZoneInfo('America/New_York')) - timedelta(hours=4)).date()
    sunday = today - timedelta(days=(today.weekday() + 1) % 7)
    result = admin.post('/api/staff/setup', data={'name': 'Ask term', 'start_date': sunday.isoformat(), 'weeks': 2})
    assert result.ok, result.text()
    result = admin.put('/api/staff/coord/years', data={'name': 'Ask year', 'start_date': (today - timedelta(days=30)).isoformat(),
                                                       'end_date': (today + timedelta(days=300)).isoformat()})
    assert result.ok, result.text()
    year = result.json()['id']
    assert admin.post('/api/staff/coord/projects', data={'year_id': year, 'title': 'Spring retreat', 'members': []}).ok
    assert admin.post('/api/staff/students', data={'name': 'Sam Sample', 'revision': 0}).ok
    assert admin.post('/api/staff/library', data={'kind': 'document', 'name': 'Retreat packing list', 'parent': None}).ok


def ask(page, text):
    page.get_by_label('Ask or tell').fill(text)
    page.get_by_role('button', name='Send', exact=True).click()
    expect(page.get_by_text('Working on it…')).to_have_count(0)


def run(playwright, engine, width):
    api, user = register(playwright, 'Fixture ' + engine + ' ' + str(width), 'staff')
    browser = getattr(playwright, engine).launch()
    phone = width < 700
    context = browser.new_context(viewport={'width': width, 'height': 844}, has_touch=phone, storage_state=api.storage_state(),
                                  service_workers='block', reduced_motion='reduce')
    context.set_default_timeout(9000)
    context.add_init_script(BROWSER)
    page = context.new_page()
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    entries = lambda: sql('SELECT title,start_minute,end_minute FROM staff_entries WHERE user_id=?', user)

    page.goto(ACS + '/#home')
    expect(page.locator('#breadcrumb')).to_have_text('Home')
    expect(page.locator('.header-ask')).to_have_count(0)
    page.goto(ACS + '/#team/today')
    button = page.get_by_role('button', name='Ask', exact=True)
    expect(button).to_be_visible()
    assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
    boxes = [item.bounding_box() for item in page.locator('.header-actions > *:visible').all()]
    assert all(box['x'] >= 0 and box['x'] + box['width'] <= width + .5 for box in boxes), boxes
    button.click()
    dialog = page.get_by_role('dialog', name='Ask')
    expect(dialog.get_by_label('Ask or tell')).to_be_focused()
    if SHOTS:
        page.screenshot(path=f'{SHOTS}/{engine}-{width}-start.png')
    dialog.get_by_role('button', name='What do I have tomorrow?').click()
    expect(dialog.get_by_label('Ask or tell')).to_have_value('What do I have tomorrow?')
    page.keyboard.press('Enter')
    expect(dialog.get_by_text('Nothing is scheduled.')).to_be_visible()

    # A card saves nothing by itself, and asking something else sets it aside.
    ask(page, 'Lunch with Sam at noon')
    card = dialog.get_by_role('region', name='Timesheet')
    expect(card).to_contain_text('Add Lunch')
    expect(card).to_contain_text('12:00 PM – 1:00 PM')
    expect(card).to_contain_text('Students: Sam Sample')
    if SHOTS:
        page.screenshot(path=f'{SHOTS}/{engine}-{width}-card.png')
    box = card.bounding_box()
    assert box['x'] >= 0 and box['x'] + box['width'] <= width
    assert entries() == []
    ask(page, 'Lunch with Sam at noon please')
    expect(card.first).to_contain_text('Not saved')
    expect(card.first.get_by_role('button')).to_have_count(0)
    card.last.get_by_role('button', name='Save to timesheet').click()
    expect(card.last).to_contain_text('Saved')
    assert entries() == [('Lunch', 720, 780)]

    ask(page, 'What do I have today?')
    expect(dialog.locator('.ask-answer').last).to_contain_text('Lunch')
    ask(page, 'Add a to-do to buy snacks')
    todo = dialog.get_by_role('region', name='New to-do')
    todo.get_by_role('button', name='Dismiss').click()
    expect(todo).to_contain_text('Not saved')
    assert sql('SELECT count(*) FROM staff_todos WHERE assignee_id=?', user) == [(0,)]
    ask(page, 'Add a to-do to buy snacks')
    dialog.get_by_role('region', name='New to-do').last.get_by_role('button', name='Add to-do').click()
    expect(todo.last).to_contain_text('Saved')
    assert sql('SELECT count(*) FROM staff_todos WHERE assignee_id=?', user) == [(1,)]

    # A change someone else made first is refused, and the card says so.
    sql("UPDATE staff_coord_projects SET stage='planning'")
    ask(page, 'Mark the retreat ready')
    project = dialog.get_by_role('region', name='Edit project')
    expect(project).to_contain_text('Planning → Ready')
    sql('UPDATE staff_coord_projects SET revision=revision+1')
    project.get_by_role('button', name='Save project').click()
    expect(project.get_by_role('alert')).to_contain_text('changed since')
    ask(page, 'Mark the retreat ready')
    project.last.get_by_role('button', name='Save project').click()
    expect(project.last).to_contain_text('Saved')
    assert sql('SELECT stage FROM staff_coord_projects') == [('ready',)]

    # The conversation and an unsent draft survive closing; Today shows the change with Undo.
    dialog.get_by_label('Ask or tell').fill('Half a thought')
    dialog.get_by_role('button', name='Close').click()
    expect(dialog).to_have_count(0)
    expect(page.locator('[data-today-entry]').filter(has_text='Lunch')).to_have_count(1)
    expect(page.locator('.team-history')).to_contain_text('Edited project · Spring retreat')
    for left in ('snacks', 'Lunch'):
        page.get_by_role('button', name='Undo', exact=True).click()
        expect(page.locator('.staff-history-note')).to_contain_text('Undo · ')
        expect(page.locator('.staff-history-note')).to_contain_text(left)
    assert sql('SELECT stage FROM staff_coord_projects') == [('planning',)]
    expect(page.locator('.header-ask')).to_have_count(1)
    button.click()
    expect(dialog.get_by_label('Ask or tell')).to_have_value('Half a thought')
    expect(dialog.locator('.ask-mine')).to_have_count(8)
    ask(page, 'Find the packing list')
    dialog.get_by_role('link', name='Retreat packing list').click()
    expect(page).to_have_url(ACS + '/#team/coord/library/' + sql("SELECT id FROM staff_library WHERE name='Retreat packing list'")[0][0])

    page.goto(ACS + '/#team/sheet')
    expect(page.locator('.staff-calendar')).to_be_visible()
    expect(page.locator('.header-ask')).to_have_count(1)
    page.goto(ACS + '/#home')
    expect(page.locator('.header-ask')).to_have_count(0)
    assert not errors, errors
    browser.close()
    print(engine, width, 'passed')


with sync_playwright() as playwright:
    if not sql('SELECT 1 FROM staff_terms WHERE active=1'):
        seed(playwright)
    for engine in sys.argv[1:] or ['chromium', 'webkit']:
        for width in (320, 390, 1200):
            run(playwright, engine, width)
