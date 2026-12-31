import {staffDay} from '../public/staff-calc.js';

export const projectTasksSql=`SELECT t.id,t.text AS title,t.done_at IS NOT NULL AS done,t.assignee_id,t.assignee_name,
  t.due_date,t.revision,p.id AS project_id,p.title AS project_title FROM staff_coord_tasks t
  JOIN staff_coord_projects p ON p.id=t.project_id WHERE t.deleted_by IS NULL AND p.archived_at IS NULL`;

// Unfinished to-dos due within 24 hours or overdue. The Team tab and the app icon both use these counts.
export async function dueTodoCounts(db,user){
  const [todos,projects]=await Promise.all([
    db.prepare(`SELECT COUNT(CASE WHEN assignee_id=? THEN 1 END) AS mine,
      COUNT(CASE WHEN assignee_id<>? THEN 1 END) AS others FROM staff_todos
      WHERE deleted_by IS NULL AND done=0 AND due_at<=?`).bind(user,user,Date.now()+86400000).first(),
    db.prepare(`SELECT count(CASE WHEN assignee_id=? THEN 1 END) AS mine,
      count(CASE WHEN assignee_id<>? OR assignee_name IS NOT NULL THEN 1 END) AS others FROM (${projectTasksSql})
      WHERE done=0 AND due_date<=?`).bind(user,user,staffDay().date).first()
  ]);
  return {mine:todos.mine+projects.mine,others:todos.others+projects.others};
}
