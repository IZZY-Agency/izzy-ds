// test input: Kotlin 2.2 context parameters, which detekt 1.23.8's Kotlin 2.0.21 parser cannot read (it reads guard
// conditions and multi-dollar interpolation; evidence/probe-v2-syntax in the ledger of Plan 6 Tasks 15 and 16)
package demo

import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp

class Logger

context(logger: Logger)
fun log(): Logger = logger

val modernGap = 13.dp

@Composable
fun ModernNoModifier() {
    Text(text = stringResource(R.string.x))
}
