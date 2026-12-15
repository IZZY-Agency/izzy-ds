// test input: one finding of each kit rule
package demo

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp

val gap = 13.dp

@Composable
fun BadPanel(modifier: Modifier = Modifier) {
    Box(modifier.padding(DsSpace.unknownGap))
    Text("Hello")
}
