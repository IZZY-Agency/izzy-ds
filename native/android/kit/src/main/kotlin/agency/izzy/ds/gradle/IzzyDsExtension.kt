package agency.izzy.ds.gradle

import org.gradle.api.file.DirectoryProperty
import org.gradle.api.file.RegularFileProperty
import org.gradle.api.provider.ListProperty
import org.gradle.api.provider.Property

/**
 * `izzyDs { … }` in an app module's build file. izzy-ds's install step sets [tokensDir], [renderMatrix],
 * [previewPackages] and [packageDir]; the others have defaults.
 */
abstract class IzzyDsExtension {
    /** The generated Kotlin of the design tokens (`<tokens-dist>/android/kotlin`), added to every variant's sources. */
    abstract val tokensDir: DirectoryProperty

    /** The generated render matrix (`<tokens-dist>/android/izzy-ds-render-matrix.json`). */
    abstract val renderMatrix: RegularFileProperty

    /** The packages Roborazzi scans for `@Preview` functions. */
    abstract val previewPackages: ListProperty<String>

    /** Where the screenshot goldens live. Default: `<module>/src/test/screenshots`. */
    abstract val screenshotsDir: DirectoryProperty

    /** The Android SDK level Robolectric renders the previews with. Default: 35. */
    abstract val robolectricSdk: Property<Int>

    /** The repository's `config.packageDir`, the folder holding `node_modules/izzy-ds`. */
    abstract val packageDir: DirectoryProperty
}
