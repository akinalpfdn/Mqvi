package net.mqvi.app;

/** Orders IME animation frames and non-animated window changes on the UI thread. */
final class KeyboardInsetState<T> {
    static final int UNCHANGED = -1;
    private T current;
    private boolean targetApplied;
    private int lastBottom;

    void prepare(T animation) {
        current = animation;
        targetApplied = false;
        // A reversal can end at the same height after intermediate frames moved the page.
        // The next resting value must be published even if it arrives via requestApplyInsets.
        lastBottom = UNCHANGED;
    }

    boolean owns(T animation) {
        return current != null && current == animation;
    }

    // WebView acknowledges asynchronously, sometimes after a reversal.
    void acknowledgeTarget(T animation) {
        if (owns(animation)) targetApplied = true;
    }

    boolean needsProgress(T animation) {
        return owns(animation) && !targetApplied;
    }

    boolean finish(T animation) {
        if (!owns(animation)) return false;
        current = null;
        return true;
    }

    static int bottomInset(boolean visible, int ime, int navigation) {
        return visible ? Math.max(0, ime - navigation) : 0;
    }

    // Between prepare and start Android applies the *target* insets before the first frame.
    // Outside animations, this may be the only notification of a hidden keyboard.
    int apply(boolean visible, int ime, int navigation) {
        if (current != null) return UNCHANGED;
        int bottom = bottomInset(visible, ime, navigation);
        if (bottom == lastBottom) return UNCHANGED;
        lastBottom = bottom;
        return bottom;
    }
}
