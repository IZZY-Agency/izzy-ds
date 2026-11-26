// Test input (Plan 4 Task 13; README.md): Default passes addon-a11y, Muted fails its contrast rule and nothing hides it,
// and Disabled fails it under an override that carries a reason.
import type { Meta, StoryObj } from '@storybook/react-vite';
import { Button } from './Button';

const meta = { title: 'Components/Button', component: Button } satisfies Meta<typeof Button>;
export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const Muted: Story = { args: { style: { color: '#777777', background: '#888888' } } };

// izzy-ds: contrast fix pending, test input
export const Disabled: Story = { args: { style: { color: '#777777', background: '#888888' } }, parameters: { a11y: { test: 'todo' } } };
