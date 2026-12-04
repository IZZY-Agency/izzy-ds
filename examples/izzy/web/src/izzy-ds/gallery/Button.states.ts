// Button's states (spec specs/components/button.md): the props each one renders with. The secondary link has a hover
// and a focus look of its own, and no pressed, disabled or loading form.
export default {
  default: {},
  hover: { state: 'hover' },
  'hover-secondary': { state: 'hover', control: 'secondary' },
  focus: { state: 'focus' },
  'focus-secondary': { state: 'focus', control: 'secondary' },
  pressed: { state: 'pressed' },
  disabled: { disabled: true },
  loading: { loading: true },
};
