package app.poutine.mobile;

import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        // In-app plugins must be registered before the bridge is created.
        registerPlugin(PoutineVaultPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
