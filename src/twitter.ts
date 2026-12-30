import { join } from "node:path";
import { saveImages } from "./lib/images.ts";
import { oneLine, truncate, untrusted } from "./lib/text.ts";
import { localDate } from "./lib/time.ts";

const base = "https://api.fxtwitter.com/2";
const maxImages = 10;

interface Media {
  type?: string;
  url?: string;
  duration?: number;
  altText?: string;
}

interface Post {
  type?: string;
  id: string;
  url?: string;
  text?: string;
  author?: { screen_name?: string; name?: string };
  created_timestamp?: number;
  likes?: number;
  replies?: number;
  media?: { all?: Media[] };
  quote?: Post | null;
  reposted_by?: { screen_name?: string } | null;
  replying_to?: { screen_name?: string } | null;
  article?: { title?: string; content?: { blocks?: { text?: string }[] } } | null;
  community_note?: { text?: string } | null;
}

interface Answer {
  status?: Post | null;
  thread?: Post[] | null;
  replies?: Post[] | null;
  results?: Post[] | null;
}

export interface Lookup {
  target: string;
  limit: number;
  saveTo: string | null;
  waitMs?: number;
}

const get = async (path: string, missing: string, waitMs: number): Promise<Answer> => {
  let problem = "";
  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt) await new Promise((resolve) => setTimeout(resolve, waitMs * attempt));
    try {
      const response = await fetch(`${base}/${path}`, { signal: AbortSignal.timeout(15_000), headers: { accept: "application/json" } });
      if (response.status === 404) throw new Error(missing);
      if (response.ok) return (await response.json()) as Answer;
      problem = `status ${response.status}`;
    } catch (error) {
      problem = error instanceof Error ? error.message : String(error);
      if (problem === missing) throw error;
    }
  }
  throw new Error(`fxtwitter didn't answer after 4 tries (${problem}). Try again in a bit.`);
};

const isPost = (post: Post | null | undefined): post is Post => Boolean(post?.id && post.author);

const when = (post: Post): string =>
  post.created_timestamp ? new Date(post.created_timestamp * 1_000).toLocaleString("en-US", { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "no date";

const describe = (post: Post, max: number, nested = false): string => {
  const article = post.article ? [`article: ${post.article.title ?? ""}`, ...(post.article.content?.blocks ?? []).map((block) => block.text ?? "")].join("\n") : "";
  return [
    `[@${post.author?.screen_name} (${oneLine(post.author?.name ?? "", 60)}) · ${when(post)}${post.likes === undefined ? "" : ` · ${post.likes} likes`}${post.replying_to?.screen_name ? ` · replying to @${post.replying_to.screen_name}` : ""}${post.reposted_by?.screen_name ? ` · reposted by @${post.reposted_by.screen_name}` : ""} · ${post.url ?? post.id}]`,
    truncate(post.text ?? "", max),
    truncate(article, max * 3),
    ...(post.media?.all ?? []).map((item) => `(${item.type ?? "media"}${item.duration ? `, ${Math.round(item.duration)}s` : ""}: ${item.url}${item.altText ? `, alt text: ${oneLine(item.altText, 300)}` : ""})`),
    post.community_note?.text ? `community note: ${truncate(post.community_note.text, 600)}` : "",
    !nested && isPost(post.quote) ? `quoting ${describe(post.quote, max, true)}` : "",
  ].filter(Boolean).join("\n");
};

const imagesOf = (posts: Post[]): string[] =>
  posts.flatMap((post) => [post, ...(isPost(post.quote) ? [post.quote] : [])])
    .flatMap((post) => post.media?.all ?? [])
    .filter((item) => item.type === "photo" && item.url?.startsWith("https://pbs.twimg.com/"))
    .map((item) => item.url!);

const finish = async (text: string, posts: Post[], name: string, saveTo: string | null): Promise<string> => {
  const body = untrusted("twitter", text);
  if (!saveTo) return body;
  const urls = imagesOf(posts);
  if (!urls.length) return `${body}\n(no images on it)`;
  const saved = await saveImages(join(saveTo, "inbox", localDate()), `tweet-${name}`, urls.map((url) => ({ url, size: 0, type: null })), maxImages);
  return [body, ...saved.files.map((path) => `(image: ${path})`), ...saved.skipped.map((reason) => `(skipped ${reason})`)].join("\n");
};

export const readTwitter = async ({ target, limit, saveTo, waitMs = 1_500 }: Lookup): Promise<string> => {
  const id = target.match(/\/status(?:es)?\/(\d+)/)?.[1] ?? target.match(/^\d{2,}$/)?.[0];
  if (id) {
    const missing = "That tweet doesn't exist, or it's private or deleted.";
    const answer = await get(`conversation/${id}`, missing, waitMs);
    if (!isPost(answer.status)) throw new Error(missing);
    const thread = (answer.thread ?? []).filter(isPost);
    const posts = thread.some((post) => post.id === id) ? thread : [answer.status];
    const replies = (answer.replies ?? []).filter(isPost).slice(0, limit);
    const text = [
      ...posts.map((post) => `${posts.length > 1 && post.id === id ? "(the linked one) " : ""}${describe(post, 6_000)}`),
      replies.length ? `--- ${replies.length} replies` : "",
      ...replies.map((post) => describe(post, 600)),
    ].filter(Boolean).join("\n\n");
    return finish(text, posts, id, saveTo);
  }
  const handle = target.match(/^(?:(?:https?:\/\/)?(?:www\.|mobile\.)?(?:x|twitter)\.com\/)?@?(\w{1,15})\/?(?:\?.*)?$/)?.[1];
  if (!handle) throw new Error("Give a tweet link, a tweet id or a @handle.");
  const answer = await get(`profile/${handle}/statuses?with_replies=1&count=100`, "No account with that name, or it's private.", waitMs);
  const posts = (answer.results ?? []).filter(isPost).slice(0, limit);
  if (!posts.length) return "no tweets came back";
  return finish(posts.map((post) => describe(post, 1_000)).join("\n\n"), posts, handle, saveTo);
};
