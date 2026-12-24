package agency.izzy.ds.example.ui.services

import androidx.compose.runtime.Composable
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.ui.platform.LocalConfiguration

/** The service's page in the language the app runs in (French for French, English otherwise). */
@Composable
@ReadOnlyComposable
fun ServiceEntry.currentPage(): String = page(LocalConfiguration.current.locales[0].language)
