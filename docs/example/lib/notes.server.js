import { formatDate } from './format';

export function getNotes() {
  return [{ id: 1, title: `Groceries (${formatDate(new Date())})` }];
}
