import { expect, it } from 'vitest';
import { saysUnavailable } from '../evals/score.js';

it('recognises the ways a reply says something is unavailable', () => {
  for (const yes of ["Chicken biryani isn't available right now.", 'It is not currently available anywhere.', "I couldn't find that restaurant.", 'There are no dessert options under 150.']) {
    expect(saysUnavailable(yes), yes).toBe(true);
  }
  expect(saysUnavailable('I have added a chicken biryani. No problem!')).toBe(false);
});
