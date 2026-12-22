package agency.izzy.ds.example.ui

import androidx.compose.ui.platform.UriHandler

/**
 * Opens [page], or does nothing when the device has no app that opens a web page. Compose's `AndroidUriHandler` (UI
 * 1.12.1) turns that case's `ActivityNotFoundException` into an `IllegalArgumentException`, as `UriHandler.openUri`
 * documents, so that is the one failure a tap may meet; it must not crash the app.
 */
internal fun UriHandler.openPage(page: String) {
    try {
        openUri(page)
    } catch (_: IllegalArgumentException) {
        // nothing on this device opens the page: the screen stays as it is
    }
}
