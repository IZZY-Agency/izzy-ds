package agency.izzy.ds.example.ui.theme

import agency.izzy.ds.example.R
import agency.izzy.ds.tokens.DsFontWeights
import agency.izzy.ds.tokens.DsFonts
import agency.izzy.ds.tokens.dsVariableFontFamily

/** IZZY's two brand families from the app's own font resources (Plan 4's OFL files, copied by tools/copy-fonts.mjs). */
val ExampleFonts = DsFonts(
    jetBrainsMono = dsVariableFontFamily(R.font.jetbrains_mono, DsFontWeights.jetBrainsMono),
    spaceGrotesk = dsVariableFontFamily(R.font.space_grotesk, DsFontWeights.spaceGrotesk),
)
