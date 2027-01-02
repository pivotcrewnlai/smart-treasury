import { useEffect, useId, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";

const KEY = "st_open";
const read = (): Record<string, boolean> => { try { return JSON.parse(localStorage.getItem(KEY) ?? "{}"); } catch { return {}; } };

/**
 * A card that opens and closes. The closed header still shows a one-line summary, and `alert` stays visible
 * when closed so a warning is never hidden. Open/closed is remembered on this device; a link like #bills opens it.
 */
export function Section({ id, title, summary, alert, defaultOpen = false, nested = false, children }:
  { id: string; title: string; summary?: ReactNode; alert?: ReactNode; defaultOpen?: boolean; nested?: boolean; children: ReactNode }) {
  const panel = useId();
  const [open, setOpen] = useState<boolean>(() => read()[id] ?? defaultOpen);
  const set = (v: boolean) => { setOpen(v); const s = read(); s[id] = v; try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* private mode: fine */ } };
  useEffect(() => {
    const here = () => location.hash === `#${id}`;
    if (here()) setOpen(true);
    // The browser scrolls before the section opens and the page grows, which leaves it halfway down: scroll again once it is open.
    const f = () => { if (here()) { flushSync(() => setOpen(true)); document.getElementById(id)?.scrollIntoView(); } };
    window.addEventListener("hashchange", f); return () => window.removeEventListener("hashchange", f);
  }, [id]);
  const Head = nested ? "h3" : "h2";
  return (
    <section className={`card sect${nested ? " nested" : ""}`} id={id}>
      <Head className="sect-h">
        <button className="sect-toggle" aria-expanded={open} aria-controls={panel} onClick={() => set(!open)}>
          <span className="chev" aria-hidden="true" />
          <span className="sect-title">{title}</span>
          {summary && <span className="sect-sum">{summary}</span>}
        </button>
      </Head>
      {alert && <p className="warnline" role="status">{alert}</p>}
      <div id={panel} hidden={!open} className="sect-body">{children}</div>
    </section>
  );
}
