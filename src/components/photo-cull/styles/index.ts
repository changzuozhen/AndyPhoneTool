import { photoCullDeckStyles } from './photoCullDeckStyles';
import { photoCullFloatingHudStyles } from './photoCullFloatingHudStyles';
import { photoCullHomeStyles } from './photoCullHomeStyles';
import { photoCullReviewStyles } from './photoCullReviewStyles';

export const photoCullStyles = {
  ...photoCullHomeStyles,
  ...photoCullDeckStyles,
  ...photoCullFloatingHudStyles,
  ...photoCullReviewStyles,
};

export type PhotoCullStyles = typeof photoCullStyles;

export {
  photoCullDeckStyles,
  photoCullFloatingHudStyles,
  photoCullHomeStyles,
  photoCullReviewStyles,
};
