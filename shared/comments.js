// Video comments & threaded replies loader/renderer.
const commentsUI = (() => {
  let activeVideoId = '';
  let items = [];
  let continuation = '';
  let loading = false;
  let seq = 0;

  function reset(videoId, initialContinuation) {
    activeVideoId = videoId || '';
    items = [];
    continuation = initialContinuation || '';
    loading = false;
    seq++;
  }

  async function loadMore() {
    if (loading || !continuation) return { items, hasMore: !!continuation };
    loading = true;
    const mySeq = seq;
    try {
      const raw = await platform.feed({
        kind: 'comments',
        videoId: activeVideoId,
        continuation
      });
      if (mySeq !== seq) return { items, hasMore: !!continuation };
      if (raw && !raw.error) {
        const parsed = ytParser.parseComments(raw);
        items = items.concat(parsed.comments);
        continuation = parsed.continuation || '';
      } else {
        continuation = '';
      }
    } finally {
      if (mySeq === seq) loading = false;
    }
    return { items, hasMore: !!continuation };
  }

  async function loadReplies(comment) {
    if (!comment || !comment.replyContinuation) return [];
    const raw = await platform.feed({
      kind: 'comments',
      videoId: activeVideoId,
      continuation: comment.replyContinuation
    });
    if (!raw || raw.error) return [];
    const parsed = ytParser.parseComments(raw);
    comment.replies = (comment.replies || []).concat(parsed.comments);
    comment.replyContinuation = parsed.continuation || '';
    return comment.replies;
  }

  function getItems() { return items; }
  function hasMore() { return !!continuation; }
  function isLoading() { return loading; }

  return Object.freeze({
    reset,
    loadMore,
    loadReplies,
    getItems,
    hasMore,
    isLoading
  });
})();

if (typeof module !== 'undefined') module.exports = commentsUI;
