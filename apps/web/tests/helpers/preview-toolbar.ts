import { fireEvent, screen } from '@testing-library/react';

export function reloadPreview() {
  fireEvent.click(screen.getByRole('button', { name: 'More' }));
  fireEvent.click(screen.getByRole('menuitem', { name: /reload preview/i }));
}
