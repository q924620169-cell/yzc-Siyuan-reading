export function markUnread(state) {
  delete state.completed;
  delete state.location;
  delete state.pdf;
  delete state.lastRead;
  delete state.unresolvedLocation;
  if (Array.isArray(state.history)) {
    for (const revision of state.history) if (revision) delete revision.location;
  }
  state.unread = true;
}

export function resetBookProgress(state) {
  markUnread(state);
  if (!state.course) return;
  delete state.course.currentArticleId;
  delete state.course.currentModule;
  for (const article of Object.values(state.course.articles || {})) markUnread(article);
}

export function beginReadingProgress(state, format, bookWasReset) {
  const unread = state.unread || bookWasReset && !state.lastRead && !state.pdf && !state.location;
  if (unread && format === 'PDF') state.pdf = {page:1,fraction:0};
  if (unread) state.completed = false;
  delete state.unread;
}
