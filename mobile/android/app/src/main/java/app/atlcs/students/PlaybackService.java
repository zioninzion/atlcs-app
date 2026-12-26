package app.atlcs.students;

import android.app.*;
import android.content.Intent;
import android.media.MediaMetadata;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import java.lang.ref.WeakReference;

// The shared ACS player owns audio, queue and position. Never start a second stream.
public final class PlaybackService extends Service {
    static volatile WeakReference<ACSDevice> owner = new WeakReference<>(null);
    private static final String CHANNEL = "acs_playback";
    private static final int ID = 1101;
    private final Handler timer = new Handler(Looper.getMainLooper());
    private MediaSession session;
    private PendingIntent open;

    @Override public IBinder onBind(Intent intent) { return null; }

    private void command(String action, long position) {
        ACSDevice device = owner.get();
        if (device != null) device.command(action, position);
        else stopSelf();
    }

    @Override public void onCreate() {
        super.onCreate();
        getSystemService(NotificationManager.class).createNotificationChannel(
            new NotificationChannel(CHANNEL, "Recording playback", NotificationManager.IMPORTANCE_LOW));
        open = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class)
            .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_IMMUTABLE);
        session = new MediaSession(this, "ACS Hear");
        session.setSessionActivity(open);
        session.setCallback(new MediaSession.Callback() {
            @Override public void onPlay() { command("play", 0); }
            @Override public void onPause() { command("pause", 0); }
            @Override public void onStop() { command("stop", 0); stopSelf(); }
            @Override public void onSeekTo(long ms) { command("seekto", ms); }
            @Override public void onFastForward() { command("seekforward", 0); }
            @Override public void onRewind() { command("seekbackward", 0); }
        });
        session.setActive(true);
    }

    private Notification.Action action(int icon, String label, String name) {
        Intent intent = new Intent(this, PlaybackService.class).setAction(name);
        PendingIntent target = PendingIntent.getService(this, 0, intent, PendingIntent.FLAG_IMMUTABLE);
        return new Notification.Action.Builder(android.graphics.drawable.Icon.createWithResource(this, icon),
            label, target).build();
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent.getAction() != null) {
            command(intent.getAction(), 0);
            return START_NOT_STICKY;
        }
        boolean playing = intent.getBooleanExtra("playing", false);
        String title = intent.getStringExtra("title");
        session.setMetadata(new MediaMetadata.Builder()
            .putString(MediaMetadata.METADATA_KEY_TITLE, title)
            .putString(MediaMetadata.METADATA_KEY_ARTIST, "Atlanta Christian Students")
            .putLong(MediaMetadata.METADATA_KEY_DURATION, intent.getLongExtra("duration", -1))
            .build());
        session.setPlaybackState(new PlaybackState.Builder()
            .setActions(PlaybackState.ACTION_PLAY_PAUSE | PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PAUSE |
                PlaybackState.ACTION_STOP | PlaybackState.ACTION_SEEK_TO | PlaybackState.ACTION_REWIND | PlaybackState.ACTION_FAST_FORWARD)
            .setState(playing ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED,
                intent.getLongExtra("position", 0), playing ? intent.getFloatExtra("rate", 1f) : 0f)
            .build());
        Notification notification = new Notification.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_notification).setContentTitle(title).setContentIntent(open)
            .setContentText("Atlanta Christian Students").setOnlyAlertOnce(true).setOngoing(playing)
            .addAction(action(android.R.drawable.ic_media_rew, "Back 10 seconds", "seekbackward"))
            .addAction(playing ? action(android.R.drawable.ic_media_pause, "Pause", "pause")
                : action(android.R.drawable.ic_media_play, "Play", "play"))
            .addAction(action(android.R.drawable.ic_media_ff, "Forward 30 seconds", "seekforward"))
            .setStyle(new Notification.MediaStyle().setMediaSession(session.getSessionToken())
                .setShowActionsInCompactView(0, 1, 2)).build();
        startForeground(ID, notification);
        timer.removeCallbacksAndMessages(null);
        if (!playing) timer.postDelayed(this::stopSelf, 300000);
        return START_NOT_STICKY;
    }

    @Override public void onDestroy() {
        timer.removeCallbacksAndMessages(null);
        session.release();
        super.onDestroy();
    }
}
