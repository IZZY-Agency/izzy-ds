package agency.izzy.ds.example.gallery

import agency.izzy.ds.example.R
import agency.izzy.ds.example.ui.components.DsEmptyState
import agency.izzy.ds.kit.DsGalleryEntry
import agency.izzy.ds.kit.DsState
import agency.izzy.ds.tokens.DsMatrix
import androidx.compose.runtime.Composable
import androidx.compose.ui.res.stringResource

// specs/patterns/empty-state.md: the site's 404 page, with its one primary action, "GO HOME".

@DsMatrix
@DsState("EmptyState", "default")
@Composable
private fun EmptyStateDefault() = Specimen {
    DsEmptyState(
        title = stringResource(R.string.not_found_title),
        message = stringResource(R.string.not_found_message),
        action = stringResource(R.string.not_found_action),
        onAction = {},
    )
}

internal val emptyStateEntries = listOf(
    DsGalleryEntry("EmptyState", "default") { EmptyStateDefault() },
)
