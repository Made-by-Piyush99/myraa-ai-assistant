package com.myraa.assistant;

import android.accessibilityservice.AccessibilityService;
import android.accessibilityservice.GestureDescription;
import android.animation.Animator;
import android.animation.AnimatorListenerAdapter;
import android.content.Context;
import android.graphics.Color;
import android.graphics.Path;
import android.graphics.PixelFormat;
import android.graphics.Rect;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.DisplayMetrics;
import android.view.Gravity;
import android.view.View;
import android.view.WindowManager;
import android.view.accessibility.AccessibilityEvent;
import android.view.accessibility.AccessibilityNodeInfo;
import org.json.JSONArray;
import org.json.JSONObject;
import java.util.List;

public class MyraaAccessibilityService extends AccessibilityService {

    private static MyraaAccessibilityService instance;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private WindowManager windowManager;

    public static MyraaAccessibilityService getInstance() {
        return instance;
    }

    public static boolean isServiceRunning() {
        return instance != null;
    }

    @Override
    public void onServiceConnected() {
        super.onServiceConnected();
        instance = this;
        windowManager = (WindowManager) getSystemService(Context.WINDOW_SERVICE);
    }

    @Override
    public void onAccessibilityEvent(AccessibilityEvent event) {
        // Passive monitoring enabled for instant UI tree inspection
    }

    @Override
    public void onInterrupt() {
        // Required callback
    }

    @Override
    public void onDestroy() {
        super.onDestroy();
        if (instance == this) {
            instance = null;
        }
    }

    public int[] getScreenDimensions() {
        int width = 1080;
        int height = 2400;
        try {
            WindowManager wm = windowManager != null ? windowManager : (WindowManager) getSystemService(Context.WINDOW_SERVICE);
            if (wm != null) {
                DisplayMetrics metrics = new DisplayMetrics();
                wm.getDefaultDisplay().getRealMetrics(metrics);
                if (metrics.widthPixels > 0 && metrics.heightPixels > 0) {
                    width = metrics.widthPixels;
                    height = metrics.heightPixels;
                }
            }
        } catch (Exception ignored) {}
        return new int[]{width, height};
    }

    /**
     * Shows a non-touchable visual pulse indicator at (x, y) via Accessibility Overlay
     * so the user can see MYRAA interacting with the screen without blocking user touch.
     */
    public void showTouchPulse(final float x, final float y, final boolean isSwipe) {
        mainHandler.post(() -> {
            try {
                WindowManager wm = windowManager != null ? windowManager : (WindowManager) getSystemService(Context.WINDOW_SERVICE);
                if (wm == null) return;

                final View pulseView = new View(this);
                int sizePx = 110;
                GradientDrawable gd = new GradientDrawable();
                gd.setShape(GradientDrawable.OVAL);
                gd.setColor(isSwipe ? Color.argb(70, 56, 189, 248) : Color.argb(90, 168, 85, 247));
                gd.setStroke(6, isSwipe ? Color.rgb(56, 189, 248) : Color.rgb(192, 132, 252));
                pulseView.setBackground(gd);

                int type = Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP_MR1
                        ? WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY
                        : WindowManager.LayoutParams.TYPE_SYSTEM_OVERLAY;

                WindowManager.LayoutParams params = new WindowManager.LayoutParams(
                        sizePx,
                        sizePx,
                        type,
                        WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
                                | WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE
                                | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
                        PixelFormat.TRANSLUCENT
                );
                params.gravity = Gravity.TOP | Gravity.START;
                params.x = Math.max(0, Math.round(x - sizePx / 2f));
                params.y = Math.max(0, Math.round(y - sizePx / 2f));

                wm.addView(pulseView, params);
                pulseView.setScaleX(0.4f);
                pulseView.setScaleY(0.4f);
                pulseView.animate()
                        .scaleX(1.35f)
                        .scaleY(1.35f)
                        .alpha(0f)
                        .setDuration(420)
                        .setListener(new AnimatorListenerAdapter() {
                            @Override
                            public void onAnimationEnd(Animator animation) {
                                try {
                                    wm.removeView(pulseView);
                                } catch (Exception ignored) {}
                            }
                        })
                        .start();
            } catch (Exception ignored) {}
        });
    }

    public boolean performTap(float x, float y) {
        showTouchPulse(x, y, false);
        Path clickPath = new Path();
        clickPath.moveTo(x, y);
        GestureDescription.StrokeDescription stroke =
                new GestureDescription.StrokeDescription(clickPath, 0, 60);
        GestureDescription.Builder builder = new GestureDescription.Builder();
        builder.addStroke(stroke);
        return dispatchGesture(builder.build(), null, null);
    }

    public boolean performLongPress(float x, float y, long durationMs) {
        showTouchPulse(x, y, false);
        Path clickPath = new Path();
        clickPath.moveTo(x, y);
        GestureDescription.StrokeDescription stroke =
                new GestureDescription.StrokeDescription(clickPath, 0, Math.max(600, durationMs));
        GestureDescription.Builder builder = new GestureDescription.Builder();
        builder.addStroke(stroke);
        return dispatchGesture(builder.build(), null, null);
    }

    public boolean performDoubleTap(float x, float y) {
        boolean first = performTap(x, y);
        mainHandler.postDelayed(() -> performTap(x, y), 140);
        return first;
    }

    public boolean performSwipe(float startX, float startY, float endX, float endY, long durationMs) {
        showTouchPulse(startX, startY, true);
        Path swipePath = new Path();
        swipePath.moveTo(startX, startY);
        swipePath.lineTo(endX, endY);
        GestureDescription.StrokeDescription stroke =
                new GestureDescription.StrokeDescription(swipePath, 0, Math.max(120, durationMs));
        GestureDescription.Builder builder = new GestureDescription.Builder();
        builder.addStroke(stroke);
        return dispatchGesture(builder.build(), null, null);
    }

    public boolean scrollDirection(String direction) {
        int[] dims = getScreenDimensions();
        float w = dims[0];
        float h = dims[1];
        String dir = direction != null ? direction.toLowerCase().trim() : "down";
        switch (dir) {
            case "up":
                return performSwipe(w * 0.5f, h * 0.30f, w * 0.5f, h * 0.78f, 320);
            case "left":
                return performSwipe(w * 0.85f, h * 0.5f, w * 0.15f, h * 0.5f, 300);
            case "right":
                return performSwipe(w * 0.15f, h * 0.5f, w * 0.85f, h * 0.5f, 300);
            case "down":
            default:
                return performSwipe(w * 0.5f, h * 0.78f, w * 0.5f, h * 0.28f, 320);
        }
    }

    public boolean performHome() {
        return performGlobalAction(GLOBAL_ACTION_HOME);
    }

    public boolean performBack() {
        return performGlobalAction(GLOBAL_ACTION_BACK);
    }

    public boolean performRecents() {
        return performGlobalAction(GLOBAL_ACTION_RECENTS);
    }

    public boolean performNotifications() {
        return performGlobalAction(GLOBAL_ACTION_NOTIFICATIONS);
    }

    public boolean performQuickSettings() {
        return performGlobalAction(GLOBAL_ACTION_QUICK_SETTINGS);
    }

    public boolean performScreenshot() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            return performGlobalAction(GLOBAL_ACTION_TAKE_SCREENSHOT);
        }
        return false;
    }

    /**
     * Types text into focused input OR finds the first editable field on screen automatically.
     */
    public boolean typeText(String text) {
        AccessibilityNodeInfo root = getRootInActiveWindow();
        if (root == null) return false;

        AccessibilityNodeInfo target = root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT);
        if (target == null || !target.isEditable()) {
            target = findFirstEditableNode(root);
        }
        if (target == null) return false;

        Rect bounds = new Rect();
        target.getBoundsInScreen(bounds);
        if (!bounds.isEmpty()) {
            target.performAction(AccessibilityNodeInfo.ACTION_FOCUS);
            target.performAction(AccessibilityNodeInfo.ACTION_CLICK);
        }

        Bundle arguments = new Bundle();
        arguments.putCharSequence(
                AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE,
                text != null ? text : ""
        );
        return target.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, arguments);
    }

    public boolean submitFocusedInput() {
        AccessibilityNodeInfo root = getRootInActiveWindow();
        if (root == null) return false;
        AccessibilityNodeInfo target = root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT);
        if (target == null) target = findFirstEditableNode(root);
        if (target != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            if (target.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.getId())) {
                return true;
            }
        }
        return clickByText("Send") || clickByText("Search") || clickByText("Go");
    }

    private AccessibilityNodeInfo findFirstEditableNode(AccessibilityNodeInfo node) {
        if (node == null) return null;
        if (node.isEditable() && node.isVisibleToUser()) {
            return node;
        }
        for (int i = 0; i < node.getChildCount(); i++) {
            AccessibilityNodeInfo found = findFirstEditableNode(node.getChild(i));
            if (found != null) return found;
        }
        return null;
    }

    /**
     * Clicks an element by visible text, contentDescription, or viewId — falls back to coordinate tap!
     */
    public boolean clickByText(String targetText) {
        AccessibilityNodeInfo root = getRootInActiveWindow();
        if (root == null || targetText == null || targetText.trim().isEmpty()) return false;

        String needle = targetText.trim().toLowerCase();

        // 1. Standard Android lookup first
        List<AccessibilityNodeInfo> nodes = root.findAccessibilityNodeInfosByText(targetText);
        if (nodes != null) {
            for (AccessibilityNodeInfo node : nodes) {
                if (tryClickNodeOrBounds(node)) return true;
            }
        }

        // 2. Deep recursive match on text, contentDescription, and viewIdResourceName
        AccessibilityNodeInfo matched = findNodeByQuery(root, needle);
        if (matched != null) {
            return tryClickNodeOrBounds(matched);
        }
        return false;
    }

    private AccessibilityNodeInfo findNodeByQuery(AccessibilityNodeInfo node, String needle) {
        if (node == null || !node.isVisibleToUser()) return null;

        String t = node.getText() != null ? node.getText().toString().toLowerCase() : "";
        String d = node.getContentDescription() != null ? node.getContentDescription().toString().toLowerCase() : "";
        String id = node.getViewIdResourceName() != null ? node.getViewIdResourceName().toLowerCase() : "";

        if (t.contains(needle) || d.contains(needle) || id.endsWith(needle)) {
            return node;
        }

        for (int i = 0; i < node.getChildCount(); i++) {
            AccessibilityNodeInfo found = findNodeByQuery(node.getChild(i), needle);
            if (found != null) return found;
        }
        return null;
    }

    private boolean tryClickNodeOrBounds(AccessibilityNodeInfo node) {
        if (node == null) return false;
        if (node.isClickable()) {
            if (node.performAction(AccessibilityNodeInfo.ACTION_CLICK)) {
                Rect r = new Rect();
                node.getBoundsInScreen(r);
                if (!r.isEmpty()) showTouchPulse(r.centerX(), r.centerY(), false);
                return true;
            }
        }
        AccessibilityNodeInfo parent = node.getParent();
        while (parent != null) {
            if (parent.isClickable()) {
                if (parent.performAction(AccessibilityNodeInfo.ACTION_CLICK)) {
                    Rect r = new Rect();
                    parent.getBoundsInScreen(r);
                    if (!r.isEmpty()) showTouchPulse(r.centerX(), r.centerY(), false);
                    return true;
                }
            }
            parent = parent.getParent();
        }

        // Coordinate gesture tap fallback (works for WebViews, Flutter, YouTube, Instagram)
        Rect bounds = new Rect();
        node.getBoundsInScreen(bounds);
        if (!bounds.isEmpty() && bounds.centerX() > 0 && bounds.centerY() > 0) {
            return performTap(bounds.centerX(), bounds.centerY());
        }
        return false;
    }

    /**
     * Extracts structured interactive UI elements with coordinates for Skydive Screen Pilot.
     */
    public String dumpInteractiveTreeJson() {
        JSONArray elements = new JSONArray();
        AccessibilityNodeInfo root = getRootInActiveWindow();
        if (root == null) return elements.toString();

        collectInteractiveNodes(root, elements, 65);
        return elements.toString();
    }

    private void collectInteractiveNodes(AccessibilityNodeInfo node, JSONArray elements, int maxItems) {
        if (node == null || elements.length() >= maxItems) return;
        if (!node.isVisibleToUser()) return;

        CharSequence text = node.getText();
        CharSequence desc = node.getContentDescription();
        String viewId = node.getViewIdResourceName();
        boolean isInteractive = node.isClickable() || node.isEditable() || node.isScrollable();

        if (isInteractive || (text != null && text.length() > 0) || (desc != null && desc.length() > 0)) {
            Rect bounds = new Rect();
            node.getBoundsInScreen(bounds);
            if (!bounds.isEmpty() && bounds.width() > 4 && bounds.height() > 4) {
                try {
                    JSONObject item = new JSONObject();
                    item.put("i", elements.length());
                    if (text != null && text.length() > 0) item.put("text", text.toString());
                    if (desc != null && desc.length() > 0) item.put("desc", desc.toString());
                    if (viewId != null && viewId.contains("/")) {
                        item.put("id", viewId.substring(viewId.indexOf("/") + 1));
                    }
                    if (node.isClickable()) item.put("click", true);
                    if (node.isEditable()) item.put("edit", true);
                    if (node.isScrollable()) item.put("scroll", true);
                    item.put("x", bounds.centerX());
                    item.put("y", bounds.centerY());
                    elements.put(item);
                } catch (Exception ignored) {}
            }
        }

        for (int i = 0; i < node.getChildCount(); i++) {
            if (elements.length() >= maxItems) break;
            collectInteractiveNodes(node.getChild(i), elements, maxItems);
        }
    }

    /**
     * Recursively collects all readable text visible on the Android screen.
     */
    public String dumpScreenText() {
        AccessibilityNodeInfo root = getRootInActiveWindow();
        if (root == null) return "Screen content empty or inaccessible.";

        StringBuilder sb = new StringBuilder();
        collectText(root, sb);
        return sb.toString();
    }

    private void collectText(AccessibilityNodeInfo node, StringBuilder sb) {
        if (node == null || !node.isVisibleToUser()) return;

        CharSequence text = node.getText();
        if (text != null && text.length() > 0) {
            sb.append(text).append("\n");
        }
        CharSequence desc = node.getContentDescription();
        if (desc != null && desc.length() > 0 && !desc.equals(text)) {
            sb.append("[").append(desc).append("]\n");
        }

        for (int i = 0; i < node.getChildCount(); i++) {
            collectText(node.getChild(i), sb);
        }
    }
}
