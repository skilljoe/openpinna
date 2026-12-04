// Plays the OpenPinna film on the page in a modal dialog. The Vimeo player is only loaded
// once someone presses play (with Vimeo's do-not-track flag), and Escape or the close
// button stops it by removing the player.
import { useEffect, useRef, useState } from 'react';
import { Play, X } from 'lucide-react';
import { FILM_EMBED_URL, FILM_URL } from '@/lib/site';

export function FilmButton({ className = 'film-link', label = 'Watch the OpenPinna film' }: { className?: string; label?: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const d = dialog.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);

  return <>
    <a className={className} href={FILM_URL} onClick={(e) => { if (typeof HTMLDialogElement === 'function') { e.preventDefault(); setOpen(true); } }}>
      <span className="play-icon"><Play size={15} fill="currentColor" aria-hidden /></span> {label}
    </a>
    <dialog ref={dialog} className="film-dialog" aria-label="The OpenPinna film" onClose={() => setOpen(false)} onClick={(e) => { if (e.target === dialog.current) setOpen(false); }}>
      <div className="film-frame">
        <button type="button" className="film-close" onClick={() => setOpen(false)} aria-label="Close the film"><X size={20} aria-hidden /></button>
        {open && <iframe src={`${FILM_EMBED_URL}&autoplay=1`} title="The OpenPinna film" allow="autoplay; fullscreen; picture-in-picture" allowFullScreen />}
      </div>
    </dialog>
  </>;
}
