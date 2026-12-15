package net.mqvi.app;

import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.graphics.Rect;
import android.os.Build;
import android.util.AttributeSet;
import android.view.ActionMode;
import android.view.Menu;
import android.view.MenuItem;
import android.view.View;
import com.getcapacitor.CapacitorWebView;

public final class MqviWebView extends CapacitorWebView {
    public MqviWebView(Context context, AttributeSet attrs) {
        super(context, attrs);
    }

    @Override
    public ActionMode startActionMode(ActionMode.Callback callback, int type) {
        if (type == ActionMode.TYPE_FLOATING && "samsung".equalsIgnoreCase(Build.MANUFACTURER)) {
            callback = new SelectionCallback(callback);
        }
        return super.startActionMode(callback, type);
    }

    private static final class SelectionCallback extends ActionMode.Callback2 {
        private static final ComponentName MANAGE_APPS = new ComponentName(
            "com.android.settings", "com.samsung.android.settings.display.SecProcessTextManageAppsFragment"
        );
        private final ActionMode.Callback delegate;

        SelectionCallback(ActionMode.Callback delegate) {
            this.delegate = delegate;
        }

        @Override
        public boolean onCreateActionMode(ActionMode mode, Menu menu) {
            return delegate.onCreateActionMode(mode, menu);
        }

        @Override
        public boolean onPrepareActionMode(ActionMode mode, Menu menu) {
            boolean changed = delegate.onPrepareActionMode(mode, menu);
            // Chromium rebuilds this menu and uses Menu.NONE for multiple actions.
            // Hide only the Samsung settings shortcut, regardless of device language.
            for (int i = 0; i < menu.size(); i++) {
                MenuItem item = menu.getItem(i);
                Intent intent = item.getIntent();
                if (intent != null && MANAGE_APPS.equals(intent.getComponent()) && item.isVisible()) {
                    item.setVisible(false);
                    changed = true;
                }
            }
            return changed;
        }

        @Override
        public void onGetContentRect(ActionMode mode, View view, Rect outRect) {
            if (delegate instanceof ActionMode.Callback2) {
                ((ActionMode.Callback2) delegate).onGetContentRect(mode, view, outRect);
            } else {
                super.onGetContentRect(mode, view, outRect);
            }
        }

        @Override
        public boolean onActionItemClicked(ActionMode mode, MenuItem item) {
            return delegate.onActionItemClicked(mode, item);
        }

        @Override
        public void onDestroyActionMode(ActionMode mode) {
            delegate.onDestroyActionMode(mode);
        }
    }
}
