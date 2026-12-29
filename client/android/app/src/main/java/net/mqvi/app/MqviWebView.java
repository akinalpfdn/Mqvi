package net.mqvi.app;

import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.graphics.Rect;
import android.net.Uri;
import android.os.Build;
import android.util.AttributeSet;
import android.view.ActionMode;
import android.view.Menu;
import android.view.MenuItem;
import android.view.View;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputConnection;
import android.view.inputmethod.InputMethodManager;
import androidx.core.view.inputmethod.EditorInfoCompat;
import androidx.core.view.inputmethod.InputConnectionCompat;
import androidx.core.view.inputmethod.InputContentInfoCompat;
import com.getcapacitor.CapacitorWebView;

public final class MqviWebView extends CapacitorWebView {
    private static final String[] PICTURE_TYPES = { "image/webp", "image/png", "image/gif", "image/jpeg" };

    /** Gets a picture the keyboard inserted. {@code release} has to run once it is read. */
    interface PictureReceiver {
        void onPicture(Uri uri, String mimeType, Runnable release);
    }

    private PictureReceiver pictureReceiver;
    private boolean takesPictures;

    public MqviWebView(Context context, AttributeSet attrs) {
        super(context, attrs);
    }

    void setPictureReceiver(PictureReceiver receiver) {
        pictureReceiver = receiver;
    }

    /** Whether the field that has the focus takes pictures. The keyboard asks only when it connects, so it connects anew. */
    void setTakesPictures(boolean takes) {
        if (takesPictures == takes) return;
        takesPictures = takes;
        InputMethodManager keyboard = getContext().getSystemService(InputMethodManager.class);
        if (keyboard != null && keyboard.isActive(this)) keyboard.restartInput(this);
    }

    // The web view tells keyboards that a text field takes text only, and they refuse to insert a sticker.
    @Override
    public InputConnection onCreateInputConnection(EditorInfo outAttrs) {
        InputConnection connection = super.onCreateInputConnection(outAttrs);
        if (connection == null || !takesPictures) return connection;
        EditorInfoCompat.setContentMimeTypes(outAttrs, PICTURE_TYPES);
        return InputConnectionCompat.createWrapper(connection, outAttrs, this::takePicture);
    }

    private boolean takePicture(InputContentInfoCompat content, int flags, android.os.Bundle opts) {
        PictureReceiver receiver = pictureReceiver;
        if (receiver == null || !takesPictures) return false;
        boolean needsPermission = Build.VERSION.SDK_INT >= Build.VERSION_CODES.N_MR1
            && (flags & InputConnectionCompat.INPUT_CONTENT_GRANT_READ_URI_PERMISSION) != 0;
        if (needsPermission) {
            try {
                content.requestPermission();
            } catch (RuntimeException e) {
                return false;
            }
        }
        String type = content.getDescription().getMimeTypeCount() > 0 ? content.getDescription().getMimeType(0) : "";
        receiver.onPicture(content.getContentUri(), type, () -> {
            if (needsPermission) content.releasePermission();
        });
        return true;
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
