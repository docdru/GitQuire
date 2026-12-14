import type { ReviewThread } from '@/lib/gitquire/reviews-api';

export interface ReviewWork {
  comments: number;
  suggestions: number;
}

export function reviewWorkOf(threads: readonly ReviewThread[]): ReviewWork {
  let comments = 0;
  let suggestions = 0;
  for (const thread of threads) {
    thread.comments.forEach((comment, index) => {
      if (!comment.mine) return;
      if (index === 0 && thread.suggestion !== undefined) suggestions += 1;
      else comments += 1;
    });
  }
  return { comments, suggestions };
}
