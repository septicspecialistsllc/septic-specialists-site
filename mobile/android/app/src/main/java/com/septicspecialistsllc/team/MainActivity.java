package com.septicspecialistsllc.team;

import android.os.Bundle;
import android.webkit.WebSettings;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(MetaGlassesPlugin.class);
        registerPlugin(TapToPayPlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        fitPortalToScreen();
    }

    @Override
    public void onResume() {
        super.onResume();
        fitPortalToScreen();
    }

    // The phone's "font size" setting is applied on top of the portal's own sizes inside a web view,
    // which made pages wider than the screen and pushed the bottom menu off. Keep the portal at 100%
    // (the same as it looks in Chrome) and size pages to the screen width.
    private void fitPortalToScreen() {
        if (getBridge() == null || getBridge().getWebView() == null) return;
        WebSettings s = getBridge().getWebView().getSettings();
        s.setTextZoom(100);
        s.setUseWideViewPort(true);
        s.setLoadWithOverviewMode(false);
    }
}
