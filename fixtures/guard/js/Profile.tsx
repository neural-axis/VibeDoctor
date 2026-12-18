// Guard rule fixture (JSX). Lines ending in "vd-expect: <rule-id>" must be reported.
import DOMPurify from "dompurify";

declare const el: HTMLElement;

export function Profile({ bio, name }: { bio: string; name: string }) {
  el.innerHTML = `<b>${name}</b>`; // vd-expect: js.xss-raw-html
  el.innerHTML = "";
  el.innerHTML = DOMPurify.sanitize(bio);
  el.insertAdjacentHTML("beforeend", bio); // vd-expect: js.xss-raw-html
  const apiKey = import.meta.env.VITE_OPENAI_API_KEY; // vd-expect: js.server-secret-in-client-env
  const mapsKey = import.meta.env.VITE_GOOGLE_MAPS_KEY;
  return (
    <section>
      <p>Don't paste your password here</p>
      <div dangerouslySetInnerHTML={{ __html: bio }} /> {/* vd-expect: js.xss-raw-html */}
      <div dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(bio) }} />
      <span data-key={mapsKey}>{apiKey ? "configured" : "missing"}</span>
    </section>
  );
}
