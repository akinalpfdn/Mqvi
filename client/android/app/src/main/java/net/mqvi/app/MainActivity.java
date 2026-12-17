package net.mqvi.app;

import android.content.Intent;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.WindowManager;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import androidx.activity.SystemBarStyle;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsAnimationCompat;
import androidx.core.view.WindowInsetsCompat;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.WebViewListener;
import net.mqvi.app.voice.NativeVoicePlugin;
import java.util.List;
import java.util.Locale;

public class MainActivity extends BridgeActivity {

    public static final String EXTRA_INCOMING_CALL = "incoming_call";
    public static final String EXTRA_CALL_ID = "call_id";
    // Toggled by onResume/onPause so MqviMessagingService rings natively only when the
    // app isn't in the foreground (foreground = the in-app overlay handles the ring).
    public static volatile boolean isAppForeground = false;

    // Last insets seen, as the JS that applies them. Main thread only.
    private String pendingInsetJs = null;

    // Last keyboard height pushed to the page (px, 1-decimal). Skips redundant emits — including
    // the 0s that non-IME inset animations would otherwise fire. Main thread only.
    private float lastKeyboardPx = -1f;
    private final KeyboardInsetState<WindowInsetsAnimationCompat> keyboardState = new KeyboardInsetState<>();

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(VoiceCallPlugin.class);
        registerPlugin(NativeVoicePlugin.class);
        registerPlugin(ScreenSharePlugin.class);
        registerPlugin(P2PCallPlugin.class);
        registerPlugin(OrientationPlugin.class);
        registerPlugin(MediaPosterPlugin.class);
        registerPlugin(AttachmentSaverPlugin.class);
        registerPlugin(RememberedLoginPlugin.class);
        registerPlugin(PasswordManagerPlugin.class);
        super.onCreate(savedInstanceState);
        // Android 8–9 can change icon color but AndroidX chooses its navigation scrim
        // from the OS theme. Our page can use the opposite palette. Android 7 still
        // needs the default dark scrim because it only has white navigation icons.
        if (Build.VERSION.SDK_INT >= 26 && Build.VERSION.SDK_INT < 29) {
            SystemBarStyle transparent = SystemBarStyle.auto(Color.TRANSPARENT, Color.TRANSPARENT);
            EdgeToEdge.enable(this, transparent, transparent);
        } else {
            EdgeToEdge.enable(this);
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            getBridge().getWebView().setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_YES);
        }
        handleCallLaunch(getIntent());

        installInsetHandling();
        installKeyboardInsetTracking();
    }

    // The page owns every inset: the WebView is edge-to-edge and never resizes, the system bars
    // reach CSS as --safe-area-inset-*, the keyboard as --keyboard-inset (below). Same model as iOS.
    //
    // Capacitor's SystemBars plugin listens on the WebView's container and pads its bottom by the
    // keyboard height whenever the keyboard is up, adjustNothing or not. That shrank the WebView
    // on top of --keyboard-inset, and keyboardScroll.ts (which measures the visible bottom as
    // innerHeight minus the keyboard) then subtracted the keyboard twice and scrolled fields that
    // were in plain view. Replacing that listener drops the padding; it also took Capacitor's
    // safe-area injection with it, so the WebView listener below writes the safe areas on every
    // SDK — one writer. Runs after super.onCreate, which is where SystemBars installs its own.
    private void installInsetHandling() {
        final WebView webView = getBridge().getWebView();

        ViewCompat.setOnApplyWindowInsetsListener(
            (View) webView.getParent(),
            (container, windowInsets) -> {
                container.setPadding(0, 0, 0, 0);
                return windowInsets;
            }
        );

        // Also replaces the WebView's own inset handling, so nothing in Chromium resizes its
        // viewport for the keyboard either.
        ViewCompat.setOnApplyWindowInsetsListener(
            webView,
            (view, windowInsets) -> {
                Insets insets = windowInsets.getInsets(
                    WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout()
                );
                float density = getResources().getDisplayMetrics().density;

                // Locale.US: "%.1f" of 24.0 renders as "24,0" wherever the decimal separator is a
                // comma, and "padding-top: 24,0px" is invalid at computed-value time — the padding
                // silently falls back to 0.
                pendingInsetJs = String.format(
                    Locale.US,
                    "document.documentElement.style.setProperty('--safe-area-inset-top','%.1fpx');"
                    + "document.documentElement.style.setProperty('--safe-area-inset-bottom','%.1fpx');"
                    + "document.documentElement.style.setProperty('--safe-area-inset-left','%.1fpx');"
                    + "document.documentElement.style.setProperty('--safe-area-inset-right','%.1fpx');",
                    insets.top / density,
                    insets.bottom / density,
                    insets.left / density,
                    insets.right / density
                );
                webView.evaluateJavascript(pendingInsetJs, null);
                applyKeyboardInsets(webView, windowInsets);

                return windowInsets;
            }
        );

        // The injection writes an inline style on <html>. Insets are dispatched on the first
        // layout, and the document that was live then is replaced by the app's — taking the
        // custom properties with it. Replay on every page so the value cannot go missing.
        getBridge()
            .addWebViewListener(
                new WebViewListener() {
                    @Override
                    public void onPageCommitVisible(WebView view, String url) {
                        super.onPageCommitVisible(view, url);
                        replaySafeArea(view);
                    }

                    @Override
                    public void onPageLoaded(WebView view) {
                        super.onPageLoaded(view);
                        replaySafeArea(view);
                    }
                }
            );

        ViewCompat.requestApplyInsets(webView);
    }

    private void replaySafeArea(WebView view) {
        if (pendingInsetJs != null) {
            view.evaluateJavascript(pendingInsetJs, null);
        }
    }

    // The soft keyboard is tracked separately from the safe-area insets. adjustNothing means the
    // window never resizes. Phone chat reserves the target inset at the start. Other
    // fields follow the intermediate frames while keyboardScroll.ts reveals the input.
    //
    // The callback sits on the root view and replaces the Keyboard plugin's: the plugin's root
    // callback is DISPATCH_MODE_STOP, and a STOP callback keeps the animation from every view
    // below it (ViewGroup#dispatchWindowInsetsAnimation*), so one on the WebView never ran. That
    // also ends the plugin's keyboard events on Android; nothing here listens to them any more.
    // Runs after super.onCreate, where the plugin installs its own.
    private void installKeyboardInsetTracking() {
        final WebView webView = getBridge().getWebView();
        final View root = findViewById(android.R.id.content).getRootView();

        ViewCompat.setWindowInsetsAnimationCallback(
            root,
            new WindowInsetsAnimationCompat.Callback(
                WindowInsetsAnimationCompat.Callback.DISPATCH_MODE_CONTINUE_ON_SUBTREE
            ) {
                @Override
                public void onPrepare(WindowInsetsAnimationCompat animation) {
                    if (isKeyboard(animation)) keyboardState.prepare(animation);
                }

                @Override
                public WindowInsetsAnimationCompat.BoundsCompat onStart(
                    WindowInsetsAnimationCompat animation,
                    WindowInsetsAnimationCompat.BoundsCompat bounds
                ) {
                    // onStart sees the insets the animation ends on.
                    WindowInsetsCompat insets = ViewCompat.getRootWindowInsets(root);
                    if (keyboardState.owns(animation) && insets != null) {
                        boolean showing = insets.isVisible(WindowInsetsCompat.Type.ime());
                        emitKeyboardEvent(webView, showing ? "willShow" : "willHide", insets, animation);
                    }
                    return bounds;
                }

                @Override
                public WindowInsetsCompat onProgress(
                    WindowInsetsCompat insets,
                    List<WindowInsetsAnimationCompat> runningAnimations
                ) {
                    for (WindowInsetsAnimationCompat animation : runningAnimations) {
                        if (!keyboardState.needsProgress(animation)) continue;
                        int ime = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom;
                        int nav = insets.getInsets(WindowInsetsCompat.Type.navigationBars()).bottom;
                        emitKeyboardInset(webView, Math.max(0, ime - nav), false);
                        break;
                    }
                    return insets;
                }

                @Override
                public void onEnd(WindowInsetsAnimationCompat animation) {
                    if (!keyboardState.finish(animation)) return;
                    WindowInsetsCompat insets = ViewCompat.getRootWindowInsets(root);
                    if (insets != null) applyKeyboardInsets(webView, insets);
                    else ViewCompat.requestApplyInsets(webView);
                }
            }
        );
    }

    private static boolean isKeyboard(WindowInsetsAnimationCompat animation) {
        return (animation.getTypeMask() & WindowInsetsCompat.Type.ime()) != 0;
    }

    /** `height` is the whole keyboard from the screen's bottom edge, as keyboardScroll.ts expects. */
    private void emitKeyboardEvent(WebView webView, String phase, WindowInsetsCompat insets,
                                   WindowInsetsAnimationCompat animation) {
        float density = getResources().getDisplayMetrics().density;
        boolean visible = insets.isVisible(WindowInsetsCompat.Type.ime());
        int ime = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom;
        int nav = insets.getInsets(WindowInsetsCompat.Type.navigationBars()).bottom;
        float height = visible ? ime / density : 0f;
        float inset = KeyboardInsetState.bottomInset(visible, ime, nav) / density;
        long durationMs = animation == null ? 0 : animation.getDurationMillis();
        String js = String.format(
            Locale.US,
            "window.dispatchEvent(new CustomEvent('mqvikeyboard',{cancelable:%b,detail:{phase:'%s',height:%.1f,inset:%.1f,duration:%d}}));",
            animation != null,
            phase,
            height,
            inset,
            durationMs
        );
        webView.evaluateJavascript(js, animation == null ? null : result -> {
            if ("false".equals(result)) keyboardState.acknowledgeTarget(animation);
        });
    }

    private void applyKeyboardInsets(WebView webView, WindowInsetsCompat insets) {
        boolean visible = insets.isVisible(WindowInsetsCompat.Type.ime());
        int ime = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom;
        int nav = insets.getInsets(WindowInsetsCompat.Type.navigationBars()).bottom;
        int bottom = keyboardState.apply(visible, ime, nav);
        if (bottom == KeyboardInsetState.UNCHANGED) return;
        emitKeyboardInset(webView, bottom, true);
        emitKeyboardEvent(webView, visible ? "didShow" : "didHide", insets, null);
    }

    // #root already reserves the navigation bar in --safe-area-inset-bottom.
    private void emitKeyboardInset(WebView webView, int bottom, boolean settled) {
        float keyboard = bottom / getResources().getDisplayMetrics().density;
        float rounded = Math.round(keyboard * 10f) / 10f;
        if (!settled && rounded == lastKeyboardPx) {
            return;
        }
        lastKeyboardPx = rounded;
        // Reconcile the real end value even after an interruption. Avoid another
        // inherited style change when the chat already applied this exact inset.
        String js = String.format(
            Locale.US,
            "if(window.dispatchEvent(new CustomEvent('mqvikeyboardframe',{detail:%1$.1f,cancelable:%2$b}))"
                + "&&parseFloat(document.documentElement.style.getPropertyValue('--keyboard-inset'))!==%1$.1f)"
                + "document.documentElement.style.setProperty('--keyboard-inset','%1$.1fpx');",
            rounded, !settled
        );
        webView.evaluateJavascript(js, null);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleCallLaunch(intent);
    }

    // When launched/resumed for an incoming call (via the full-screen intent), show
    // over the lock screen and turn the screen on. The actual answer/decline is handled
    // by the in-app overlay, which the server's WS connect-replay raises.
    private void handleCallLaunch(Intent intent) {
        boolean incoming = intent != null && intent.getBooleanExtra(EXTRA_INCOMING_CALL, false);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            setShowWhenLocked(incoming);
            setTurnScreenOn(incoming);
        } else if (incoming) {
            getWindow().addFlags(
                WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED
                    | WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON
            );
        } else {
            getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED
                | WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON);
        }
    }

    @Override
    public void onResume() {
        super.onResume();
        isAppForeground = true;
    }

    @Override
    public void onPause() {
        super.onPause();
        isAppForeground = false;
    }
}
