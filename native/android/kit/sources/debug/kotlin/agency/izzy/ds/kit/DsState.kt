package agency.izzy.ds.kit

/** Marks a `@Preview` function as one state of a component: izzy-ds renders it as the unit `<component>/<state>`. */
@Retention(AnnotationRetention.RUNTIME)
@Target(AnnotationTarget.FUNCTION)
annotation class DsState(val component: String, val state: String)
