package app.atlcs.students;

import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(ACSDevice.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
    }
}
