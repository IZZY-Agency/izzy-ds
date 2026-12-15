// test input: a composable that emits UI without a modifier parameter
package demo

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier

@Composable
fun NoModifierPanel() {
    Box(Modifier.padding(DsSpace.inlineMd))
}
