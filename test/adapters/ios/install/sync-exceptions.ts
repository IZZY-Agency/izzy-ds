// Test inputs for review H07: synchronized-folder exception sets added to the sync fixture's project text.
/**
 * test input: the sync fixture with an exception set on its synchronized folder, in the layout Xcode writes it
 * (WhippetNotes-style; kinds and keys as Xcode 27's DevToolsCore names them, evidence H07-xcode-exception-kinds.txt).
 */
export function withException(text: string, body: string, rootExtra = ''): string {
  return text
    .replace('/* Begin PBXFileSystemSynchronizedRootGroup section */', `/* Begin PBXFileSystemSynchronizedBuildFileExceptionSet section */\n\t\tA100000000000000000000E1 /* Exceptions for "FixtureApp" folder in "FixtureApp" target */ = {\n${body}\t\t};\n/* End PBXFileSystemSynchronizedBuildFileExceptionSet section */\n\n/* Begin PBXFileSystemSynchronizedRootGroup section */`)
    .replace('\t\t\tisa = PBXFileSystemSynchronizedRootGroup;\n', `\t\t\tisa = PBXFileSystemSynchronizedRootGroup;\n\t\t\texceptions = (\n\t\t\t\tA100000000000000000000E1 /* Exceptions for "FixtureApp" folder in "FixtureApp" target */,\n\t\t\t);\n${rootExtra}`);
}
export const excluding = (paths: string[], target = 'A10000000000000000000001', extra = '') =>
  `\t\t\tisa = PBXFileSystemSynchronizedBuildFileExceptionSet;\n${extra}\t\t\tmembershipExceptions = (\n${paths.map((p) => `\t\t\t\t${JSON.stringify(p)},\n`).join('')}\t\t\t);\n\t\t\ttarget = ${target} /* FixtureApp */;\n`;
