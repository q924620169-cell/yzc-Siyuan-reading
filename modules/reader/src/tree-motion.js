import {foldTreeBranch} from '../../../shared/motion.js';

export function toggleBranch(details, opening, viewport) {
  const children = details.querySelector(':scope > .yr-course-children, :scope > .yr-toc-children');
  if (!children) return;
  details.querySelector(':scope > summary').setAttribute('aria-expanded', String(opening));
  foldTreeBranch(children, opening, viewport, {
    expose: () => { details.open = true; },
    settle: () => { details.open = opening; },
  });
}
