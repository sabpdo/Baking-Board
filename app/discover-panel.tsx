"use client";
/** Discover cookbooks panel, split out of app/page.tsx (audit:
 *  monolith). Props are the boundary; moved verbatim. */
import { useEffect, useMemo, useRef, useState } from "react";
import type { Profile, ProfileDB, Recipe } from "@/lib/types";
import { avgRating, cardSummary, cardTags, cleanCaption, difficultyOf,
  fmtDate, isMade, matchesText, plainSummary, safeHttps,
  safePhoto } from "./page-helpers";
import { AddToBookButton, BakingIcons, HeartIcon, Icon, SafeImage, Stars,
  type AddState } from "./ui-shared";
import { cardTime } from "@/lib/recipe-time";
import { missingIngredients } from "@/lib/ingredients";

/* ---------- Discover: other bakers' public profiles ---------- */
// A baker's public profile: caption, ratings/reviews/bake photos,
// favorites, their uploaded recipes, and who they follow. Pantry,
// done dates, checked ingredients, collections, and notes stay
// private (the state API does not send them for other bakers).
export function DiscoverCookbooks({ query, db, me, recipes, loggedIn, updateMe, onRequireLogin, onOpen, onClearSearch }: {
  query: string; db: ProfileDB; me: Profile; recipes: Recipe[]; loggedIn: boolean;
  updateMe: (fn: (p: Profile) => Profile) => void;
  onRequireLogin: () => void; onOpen: (id: number) => void;
  onClearSearch?: () => void;
}) {
  const [openCookbookId, setOpenCookbookId] = useState<string | null>(null);
  const [bakerTab, setBakerTab] = useState<"bakes" | "favorites" | "uploads">("bakes");
  const openBaker = (id: string) => {
    const c = cookbooks.find((x) => x.owner.id === id);
    setBakerTab(c && !c.entries.length ? (c.favorites.length ? "favorites" : "uploads") : "bakes");
    setOpenCookbookId(id);
  };
  const discoverQ = query;
  // null = still loading (skeleton, never a fake 0); error is its
  // own state with Retry, also never shown as 0 followers.
  const [counts, setCounts] =
    useState<Record<string, { followers: number; likes: number }> | null>(null);
  const [countsError, setCountsError] = useState(false);
  const [countsNonce, setCountsNonce] = useState(0);
  const [toast, setToast] = useState("");
  useEffect(() => {
    let live = true;
    setCountsError(false);
    fetch("/api/cookbooks").then(async (r) => {
      const d = await r.json().catch(() => ({}));
      if (!live) return;
      if (r.ok && d.counts) setCounts(d.counts);
      else setCountsError(true);
    }).catch(() => { if (live) setCountsError(true); });
    return () => { live = false; };
  }, [countsNonce]);
  const byId = useMemo(() => new Map(recipes.map((r) => [r.id, r])), [recipes]);
  const cookbooks = [...new Map(db.profiles.map((p) => [p.id, p] as const)).values()]
    .filter((p) => p.id !== "guest" && (!loggedIn || p.id !== me.id))
    .map((owner) => {
      const ids = [...new Set([
        ...Object.keys(owner.ratings).map(Number),
        ...Object.keys(owner.photos).map(Number),
      ])].filter((id) => byId.has(id));
      const entries = ids.map((id) => ({
        recipe: byId.get(id)!,
        rating: owner.ratings[id],
        photos: owner.photos[id] ?? [],
      })).sort((a, b) =>
        Number(Boolean(b.photos.length)) - Number(Boolean(a.photos.length)) ||
        (b.rating?.stars ?? 0) - (a.rating?.stars ?? 0));
      const reviewCount = entries.filter((e) => e.rating?.review?.trim()).length;
      const photoCount = entries.reduce((n, e) => n + e.photos.length, 0);
      const favorites = [...new Set(owner.favs ?? [])]
        .map((id) => byId.get(id)).filter((r): r is Recipe => Boolean(r));
      const uploads = [...new Map((owner.imported ?? []).map((r) => [r.id, r] as const)).values()]
        .filter((r) => !(owner.deletedImportedIds ?? []).includes(r.id))
        .slice().sort((a, b) => b.id - a.id);
      // Cover from the recipe's own photo, never a user's uploaded bake
      // photo (an uploaded floor plan once became the public cover).
      const cover = entries.find((e) => e.recipe.imageUrl)?.recipe.imageUrl ?? null;
      return { owner, entries, reviewCount, photoCount, cover, favorites, uploads };
    })
    .filter((c) => c.entries.length > 0 || c.favorites.length > 0 || c.uploads.length > 0)
    .sort((a, b) => b.entries.length - a.entries.length || a.owner.name.localeCompare(b.owner.name));
  const entryMatches = (e: (typeof cookbooks)[number]["entries"][number], ownerName: string) =>
    matchesText(discoverQ, e.recipe.title, e.recipe.groupLabel, e.recipe.creator,
      e.recipe.category, (e.recipe.tags ?? []).join(" "), e.rating?.review, ownerName);
  const visibleCookbooks = discoverQ.trim()
    ? cookbooks.map((c) => ({ ...c, entries: c.entries.filter((e) => entryMatches(e, c.owner.name)) }))
        .filter((c) => c.entries.length || matchesText(discoverQ, c.owner.name)
          || [...c.favorites, ...c.uploads].some((r) => matchesText(discoverQ, r.title)))
    : cookbooks;
  const selected = cookbooks.find((c) => c.owner.id === openCookbookId) ?? null;
  const showToast = (msg: string) => { setToast(msg); setTimeout(() => setToast(""), 6000); };
  const toggleList = (key: "followingCookbooks" | "likedCookbooks", id: string, label: string) => {
    if (!loggedIn) { onRequireLogin(); return; }
    const active = (me[key] ?? []).includes(id);
    updateMe((p) => ({ ...p, [key]: active
      ? (p[key] ?? []).filter((x) => x !== id)
      : [...new Set([...(p[key] ?? []), id])] }));
    setCounts((prev) => {
      if (!prev) return prev;
      const cur = prev[id] ?? { followers: 0, likes: 0 };
      const field = key === "followingCookbooks" ? "followers" : "likes";
      return { ...prev, [id]: { ...cur, [field]: Math.max(0, cur[field] + (active ? -1 : 1)) } };
    });
    showToast(active ? `Removed ${label}` : label === "follow" ? "Following this cookbook" : "Liked this cookbook");
  };
  const saveRecipe = (recipe: Recipe) => {
    if (!loggedIn) { onRequireLogin(); return; }
    if (me.favs.includes(recipe.id)) { onOpen(recipe.id); return; }
    updateMe((p) => ({ ...p, favs: [...new Set([...p.favs, recipe.id])] }));
    showToast(`Saved ${recipe.title} to your book`);
  };
  // IG-style avatar: gradient ring, photo if the baker added one,
  // otherwise their initial. Public bits only, as everywhere here.
  const bakerAvatar = (owner: Profile, size: "sm" | "lg" = "sm") => (
    <span className={`baker-avatar baker-avatar-${size}`} aria-hidden="true">
      <span className="baker-avatar-inner">
        {safePhoto(owner.avatarUrl)
          ? <img src={safePhoto(owner.avatarUrl)!} alt="" />
          : owner.name.trim().charAt(0).toUpperCase() || "B"}
      </span>
    </span>);
  const socialButtons = (owner: Profile) => {
    const following = (me.followingCookbooks ?? []).includes(owner.id);
    const liked = (me.likedCookbooks ?? []).includes(owner.id);
    const c = counts?.[owner.id];
    return (
      <div className="cookbook-social">
        <button type="button" className={`follow-btn${following ? " on" : ""}`} aria-pressed={following}
          onClick={() => toggleList("followingCookbooks", owner.id, "follow")}>
          <Icon name="user" /> {following ? "Following" : "Follow"}{c?.followers ? ` · ${c.followers}` : ""}
        </button>
        <button type="button" className={`like-btn${liked ? " on" : ""}`} aria-pressed={liked}
          onClick={() => toggleList("likedCookbooks", owner.id, "like")}>
          <HeartIcon filled={liked} /> {liked ? "Liked" : "Like"}{c?.likes ? ` · ${c.likes}` : ""}
        </button>
      </div>);
  };

  if (selected) {
    const { owner } = selected;
    const entries = discoverQ.trim()
      ? selected.entries.filter((e) => entryMatches(e, owner.name)) : selected.entries;
    const followers = counts?.[owner.id]?.followers;
    const reviewed = entries.filter((e) => e.rating?.review?.trim());
    return (
      <section className="discover-wrap" aria-label={`${owner.name}'s cookbook`}>
        <button type="button" className="text-link discover-back" onClick={() => setOpenCookbookId(null)}>
          ← All bakers</button>
        <div className="baker-profile-head">
          {bakerAvatar(owner, "lg")}
          <dl className="baker-stats" aria-label={`${owner.name}'s stats`}>
            <div><dd>{selected.entries.length}</dd><dt>{selected.entries.length === 1 ? "bake" : "bakes"}</dt></div>
            <div><dd>{selected.favorites.length}</dd><dt>{selected.favorites.length === 1 ? "favorite" : "favorites"}</dt></div>
            <div><dd>{selected.uploads.length}</dd><dt>{selected.uploads.length === 1 ? "upload" : "uploads"}</dt></div>
            <div><dd>{countsError ? "—" : followers === undefined
              ? <span className="skeleton skeleton-count" role="status" aria-label="Loading follower count" />
              : followers}</dd>
              <dt>{followers === 1 ? "follower" : "followers"}</dt></div>
          </dl>
        </div>
        <div className="baker-profile-id">
          <h2>{owner.name}</h2>
          {owner.caption && <p className="baker-caption">{owner.caption}</p>}
          {(owner.followingCookbooks?.length ?? 0) > 0 && (
            <p>Following {owner.followingCookbooks!.length}{" "}
              {owner.followingCookbooks!.length === 1 ? "baker" : "bakers"}</p>)}
          {socialButtons(owner)}
        </div>
        {toast && <p className="watch-toast" role="status">{toast}</p>}
        <div className="profile-tabs baker-tabs" role="group" aria-label={`${owner.name}'s profile`}>
          {([["bakes", "Bakes", selected.entries.length],
             ["favorites", "Favorites", selected.favorites.length],
             ["uploads", "Uploads", selected.uploads.length]] as const)
            .map(([value, label, n]) => (
              <button key={value} type="button" aria-pressed={bakerTab === value}
                className={bakerTab === value ? "on" : ""}
                onClick={() => setBakerTab(value)}>
                {label}{n ? <span className="n">{n}</span> : null}</button>))}
        </div>
        {bakerTab !== "bakes" ? (
          (bakerTab === "favorites" ? selected.favorites : selected.uploads).length ? (
          <div className="baker-grid" aria-label={`${owner.name}'s ${bakerTab}`}>
            {(bakerTab === "favorites" ? selected.favorites : selected.uploads).map((recipe) => (
              <div key={recipe.id} className="baker-tile">
                <button type="button" className="baker-tile-main" onClick={() => onOpen(recipe.id)}
                  aria-label={recipe.title}>
                  {recipe.imageUrl
                    ? <SafeImage src={recipe.imageUrl} label={recipe.title} loading="lazy" />
                    : <span className="media-initial">{recipe.title.charAt(0)}</span>}
                  <span className="baker-tile-meta"><strong>{recipe.title}</strong></span>
                </button>
                <button type="button" className="baker-tile-save" onClick={() => saveRecipe(recipe)}
                  aria-label={me.favs.includes(recipe.id)
                    ? `${recipe.title} is saved — open recipe`
                    : `Save ${recipe.title} to my book`}>
                  <Icon name={me.favs.includes(recipe.id) ? "check" : "bookmark"}
                    filled={me.favs.includes(recipe.id)} />
                </button>
              </div>))}
          </div>
          ) : (
          <div className="empty-state"><BakingIcons variant="empty" />
            <p>{owner.name} has no {bakerTab} yet.</p></div>)
        ) : !entries.length ? (
          <div className="empty-state"><BakingIcons variant="empty" />
            <p>{owner.name} has not shared any reviews or bake photos yet.</p></div>
        ) : (<>
          <div className="baker-grid" aria-label={`${owner.name}'s bakes`}>
            {entries.map(({ recipe, rating, photos }) => (
              <div key={recipe.id} className="baker-tile">
                <button type="button" className="baker-tile-main" onClick={() => onOpen(recipe.id)}
                  aria-label={`${recipe.title}${rating?.stars ? `, rated ${rating.stars} of 5` : ""}`}>
                  {photos[0] || recipe.imageUrl
                    ? <SafeImage src={photos[0] ?? recipe.imageUrl!} label={recipe.title} loading="lazy" />
                    : <span className="media-initial">{recipe.title.charAt(0)}</span>}
                  <span className="baker-tile-meta">
                    <strong>{recipe.title}</strong>
                    {rating?.stars ? <Stars value={rating.stars} /> : null}
                  </span>
                </button>
                <button type="button" className="baker-tile-save" onClick={() => saveRecipe(recipe)}
                  aria-label={me.favs.includes(recipe.id)
                    ? `${recipe.title} is saved — open recipe`
                    : `Save ${recipe.title} to my book`}>
                  <Icon name={me.favs.includes(recipe.id) ? "check" : "bookmark"}
                    filled={me.favs.includes(recipe.id)} />
                </button>
              </div>))}
          </div>
          {reviewed.length > 0 && (
            <div className="baker-reviews">
              <h3>{owner.name}&apos;s reviews</h3>
              {reviewed.map(({ recipe, rating }) => (
                <button key={recipe.id} type="button" className="baker-review"
                  onClick={() => onOpen(recipe.id)}>
                  <strong>{recipe.title}</strong>
                  {rating?.stars ? <span className="discover-stars">
                    <Stars value={rating.stars} /></span> : null}
                  <span className="discover-review">“{rating!.review.trim()}”</span>
                </button>))}
            </div>)}
        </>)}
      </section>);
  }

  // Feed: public bakes (ratings, reviews, bake photos) from bakers
  // you follow. Nothing private is read here — the state API only
  // sends those public bits for other bakers, and entries are matched
  // to the shared recipe collection, so another baker's imported
  // recipes never surface. Ratings/photos carry no timestamps in the
  // data model, so the feed leads with photo bakes, then top rated,
  // rather than pretending to be chronological.
  const followingIds = new Set(me.followingCookbooks ?? []);
  const feedItemsRaw = cookbooks
    .filter((c) => followingIds.has(c.owner.id))
    .flatMap((c) => c.entries.map((e) => ({ owner: c.owner, ...e })))
    .filter((e) => !discoverQ.trim() || entryMatches(e, e.owner.name))
    .sort((a, b) =>
      Number(Boolean(b.photos.length)) - Number(Boolean(a.photos.length)) ||
      (b.rating?.stars ?? 0) - (a.rating?.stars ?? 0) ||
      a.owner.name.localeCompare(b.owner.name));
  const feedItems = [...new Map(feedItemsRaw.map((e) =>
    [`${e.owner.id}-${e.recipe.id}`, e] as const)).values()];
  const feed = (
    <section className="follow-feed" aria-label="Bakes from bakers you follow">
      <div className="account-section-head">
        <h3>From bakers you follow</h3>
        <span>{loggedIn && followingIds.size
          ? `Following ${followingIds.size} ${followingIds.size === 1 ? "baker" : "bakers"}`
          : "Public bakes only"}</span>
      </div>
      {!loggedIn ? (
        <p className="account-empty">Browsing cookbooks is open to everyone.{" "}
          <button type="button" className="text-link" onClick={onRequireLogin}>Log in</button>{" "}
          to follow bakers and see their bakes here.</p>
      ) : !followingIds.size ? (
        <p className="account-empty">You are not following anyone yet. Tap Follow on a
          baker below and their public bakes will show up here.</p>
      ) : !feedItems.length ? (
        <p className="account-empty">No public bakes from the bakers you follow
          {discoverQ.trim() ? " match that search" : " yet"}.</p>
      ) : (
        <div className="discover-entry-list">
          {feedItems.map(({ owner, recipe, rating, photos }) => (
            <article key={`${owner.id}-${recipe.id}`} className="discover-entry feed-entry">
              <button type="button" className="discover-entry-main" onClick={() => onOpen(recipe.id)}>
                <span className="discover-entry-cover">
                  {photos[0] || recipe.imageUrl
                    ? <SafeImage src={photos[0] ?? recipe.imageUrl!} label={recipe.title} loading="lazy" />
                    : <span className="media-initial">{recipe.title.charAt(0)}</span>}
                </span>
                <span className="discover-entry-text">
                  <span className="feed-owner">
                    {bakerAvatar(owner)} {owner.name} baked</span>
                  <strong>{recipe.title}</strong>
                  {rating?.stars ? <span className="discover-stars">
                    <Stars value={rating.stars} /></span> : null}
                  {rating?.review?.trim() && <span className="discover-review">“{rating.review.trim()}”</span>}
                  {photos.length > 1 && <span>{photos.length} bake photos</span>}
                </span>
              </button>
              <span className="feed-actions">
                <button type="button" className="btn discover-save" onClick={() => saveRecipe(recipe)}>
                  <Icon name={me.favs.includes(recipe.id) ? "check" : "bookmark"} filled={me.favs.includes(recipe.id)} />
                  {me.favs.includes(recipe.id) ? "Saved" : "Save to my book"}</button>
                <button type="button" className="btn" onClick={() => openBaker(owner.id)}>
                  {owner.name}&apos;s cookbook</button>
                {socialButtons(owner)}
              </span>
            </article>))}
        </div>)}
    </section>);

  return (
    <section className="discover-wrap" aria-label="Discover cookbooks">
      <div className="section-head discover-head">
        <h2 tabIndex={-1} data-view-heading>Discover bakers</h2>
      </div>
      {visibleCookbooks.length > 0 && (
        <div className="baker-stories" aria-label="Bakers">
          {visibleCookbooks.map(({ owner }) => (
            <button key={owner.id} type="button" className="baker-story"
              onClick={() => openBaker(owner.id)}
              aria-label={`Open ${owner.name}'s cookbook`}>
              {bakerAvatar(owner)}
              <span>{owner.name}</span>
            </button>))}
        </div>)}
      {countsError && (
        <p className="account-empty" role="alert">Follower and like counts could not load.
          <button type="button" className="text-link"
            onClick={() => setCountsNonce((n) => n + 1)}>Retry</button></p>)}
      {feed}
      {toast && <p className="watch-toast" role="status">{toast}</p>}
      {discoverQ.trim() && (
        <p className="watch-note" role="status">
          {visibleCookbooks.reduce((n, c) => n + c.entries.length, 0)} matching {visibleCookbooks.reduce((n, c) => n + c.entries.length, 0) === 1 ? "bake" : "bakes"}{" in "}
          {visibleCookbooks.length} {visibleCookbooks.length === 1 ? "cookbook" : "cookbooks"}</p>)}
      {!cookbooks.length ? (
        <div className="empty-state"><BakingIcons variant="empty" />
          <p>No other cookbooks yet. When another baker joins and shares a review or bake photo, it will show up here.</p></div>
      ) : !visibleCookbooks.length ? (
        <div className="empty-state"><BakingIcons variant="empty" />
          <p>No bakes match “{discoverQ.trim()}” yet — try a shorter search.</p>
          {onClearSearch && <button className="btn" onClick={onClearSearch}>Clear search</button>}</div>
      ) : (
        <div className="cookbook-grid">
          {visibleCookbooks.map(({ owner, entries, favorites, uploads }) => (
            <article key={owner.id} className="cookbook-card baker-card">
              <button type="button" className="baker-card-head" onClick={() => openBaker(owner.id)}
                aria-label={`Open ${owner.name}'s cookbook`}>
                {bakerAvatar(owner)}
                <span className="baker-card-id">
                  <strong>{owner.name}</strong>
                  <span>{[entries.length ? `${entries.length} bake${entries.length === 1 ? "" : "s"}` : "",
                    favorites.length ? `${favorites.length} favorite${favorites.length === 1 ? "" : "s"}` : "",
                    uploads.length ? `${uploads.length} upload${uploads.length === 1 ? "" : "s"}` : ""]
                    .filter(Boolean).join(" · ")}</span>
                </span>
                <span className="baker-card-open" aria-hidden="true">→</span>
              </button>
              <div className="baker-card-strip" aria-hidden="true">
                {(entries.length ? entries.slice(0, 3)
                  : [...favorites, ...uploads].slice(0, 3)
                      .map((recipe) => ({ recipe, photos: [] as string[] })))
                  .map(({ recipe, photos }) => (
                  <span key={recipe.id} className="baker-card-thumb">
                    {photos[0] || recipe.imageUrl
                      ? <SafeImage src={photos[0] ?? recipe.imageUrl!} label={recipe.title} loading="lazy" />
                      : <span className="media-initial">{recipe.title.charAt(0)}</span>}
                  </span>))}
              </div>
              {socialButtons(owner)}
            </article>))}
        </div>)}
    </section>);
}
