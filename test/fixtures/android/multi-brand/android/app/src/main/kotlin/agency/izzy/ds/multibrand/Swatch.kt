// test input: the theme's one text colour on its one surface colour, and nothing else.
package agency.izzy.ds.multibrand

import agency.izzy.ds.tokens.DsColor
import agency.izzy.ds.tokens.DsSpace
import agency.izzy.ds.tokens.DsTypography
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource

@Composable
fun Swatch(modifier: Modifier = Modifier) {
    Box(modifier.background(DsColor.surfaceDefault).padding(DsSpace.inset)) {
        Text(stringResource(R.string.swatch_label), color = DsColor.textDefault, style = DsTypography.body)
    }
}
