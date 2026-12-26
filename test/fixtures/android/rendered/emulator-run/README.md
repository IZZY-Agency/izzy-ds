# Files of a real emulator run

What the kit's `IzzyDsGalleryA11yTest` wrote on the API 35 emulator for the Compose example, as CI's `android-example` job
uploaded it: run 51967092525, job 160673258110 (26 December 2026), artifact `izzy-ds-android-device-report-7-1`, run id
`62b1c6ed-6230-b2fe9649`. None was edited.

In that run Gradle's copy from the device lost 74 of 224 results (issue #258): in the order of their names, which is the
order of the copy, files 1 to 8 arrived, 9 to 82 did not, 83 to 224 did. Here are the run's plan, which names all 224
units, and 10 of the 150 results that arrived: the 8 before the gap and the first 2 after it. The tests take files away
from these, as the lost copy did.
