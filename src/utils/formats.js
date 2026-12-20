import { isDoubleElimination } from './doubleElimination.js';

// Knockout formats build each next match from results, instead of listing
// every match up front like Round Robin.
export function isSingleElimination(format) {
  return /single elimination/i.test(format || '');
}

export { isDoubleElimination };

export function isKnockoutFormat(format) {
  return isSingleElimination(format) || isDoubleElimination(format);
}
