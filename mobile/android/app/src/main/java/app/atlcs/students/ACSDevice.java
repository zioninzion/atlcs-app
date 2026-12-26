package app.atlcs.students;

import android.content.Intent;
import java.lang.ref.WeakReference;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "ACSDevice")
public class ACSDevice extends Plugin {
    void command(String action, long position) {
        JSObject data = new JSObject();
        data.put("action", action);
        data.put("seekTime", position / 1000.0);
        notifyListeners("transport", data);
    }

    @Override protected void handleOnDestroy() {
        if (PlaybackService.owner.get() == this) {
            PlaybackService.owner.clear();
            getContext().stopService(new Intent(getContext(), PlaybackService.class));
        }
    }

    @PluginMethod
    public void playback(PluginCall call) {
        Intent intent = new Intent(getContext(), PlaybackService.class);
        String title = call.getString("title");
        if (title == null) {
            handleOnDestroy();
        } else {
            PlaybackService.owner = new WeakReference<>(this);
            intent.putExtra("title", title);
            intent.putExtra("playing", call.getBoolean("playing", false).booleanValue());
            intent.putExtra("duration", call.getData().optLong("duration", -1));
            intent.putExtra("position", call.getData().optLong("position", 0));
            intent.putExtra("rate", (float)call.getData().optDouble("rate", 1));
            try { getContext().startForegroundService(intent); }
            catch (IllegalStateException error) { call.reject("Background playback unavailable"); return; }
        }
        call.resolve();
    }

    @PluginMethod
    public void configuration(PluginCall call) {
        JSObject result = new JSObject();
        // Google Services generates this resource only in configured builds.
        int id = getContext().getResources().getIdentifier("google_app_id", "string", getContext().getPackageName());
        result.put("platform", id == 0 ? "unconfigured" : "fcm");
        call.resolve(result);
    }
}
