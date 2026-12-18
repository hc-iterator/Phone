package com.claws.term;

import android.app.Activity;
import android.os.Bundle;
import org.mozilla.geckoview.GeckoRuntime;
import org.mozilla.geckoview.GeckoSession;
import org.mozilla.geckoview.GeckoView;

/** GeckoView-99 最小 Demo：把 intent 里传的 DSH URL 直接交给 GeckoView 加载。 */
public class GeckoActivity extends Activity {
    private GeckoRuntime runtime;
    private GeckoSession session;
    private GeckoView view;

    @Override protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        String url = getIntent() != null ? getIntent().getStringExtra("url") : null;
        runtime = GeckoRuntime.getDefault(this);
        session = new GeckoSession();
        session.open(runtime);
        view = new GeckoView(this);
        view.setSession(session);
        setContentView(view);
        if (url != null && !url.isEmpty()) session.loadUri(url);
    }

    @Override protected void onDestroy() {
        try { if (session != null) session.close(); } catch (Throwable ignored) {}
        super.onDestroy();
    }
}
