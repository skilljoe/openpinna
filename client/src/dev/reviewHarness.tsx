// Development and test harness for the review tools (see client/review-harness.html). The viewers
// and the redaction editor run for real; nothing is saved, because saving needs a signed-in member.
import "../index.css";
import { createRoot } from "react-dom/client";
import { useRef, useState } from "react";
import { BoxOverlay } from "../pages/evidence/review/BoxOverlay";
import { RedactionEditor, useRedactionDraft } from "../pages/evidence/review/RedactionEditor";
import { AudioStage, ImageStage, PdfStage, VideoStage, type PlayerHandle } from "../pages/evidence/review/Viewers";
import type { MediaKind } from "../../../shared/media/spec.ts";

const params = new URLSearchParams(location.search);
const kind = (params.get("kind") ?? "video") as MediaKind;
const src = params.get("src") ?? "";
const duration = Number(params.get("duration") ?? 10);
function Harness() {
  const ed = useRedactionDraft(kind);
  const player = useRef<PlayerHandle>(null);
  const [t, setT] = useState(0);
  const [page, setPage] = useState(1);
  const overlay = ed.draft ? <BoxOverlay boxes={ed.visible(t, page)} editable drawing={ed.drawing} preview={ed.preview} selected={ed.selected} onSelect={ed.setSelected}
    onDraw={(r) => ed.draw(r, player.current?.time() ?? t, page, duration)} onChange={(id, r) => ed.change(id, r, player.current?.time() ?? t)} /> : undefined;
  (window as unknown as { spec: () => unknown }).spec = () => ed.draft?.spec;
  return <div className="rv" style={{ maxWidth: 1300, margin: 20 }}><div className="rv-grid"><div className="rv-main">
    {kind === "video" && <VideoStage ref={player} src={src} onTime={setT} overlay={overlay} label="clip" frameRate={25} />}
    {kind === "audio" && <AudioStage ref={player} src={src} onTime={setT} waveform={Array.from({ length: 400 }, (_, i) => Math.abs(Math.sin(i / 9)))} ranges={ed.draft?.spec.audio ?? []} label="tone" />}
    {kind === "image" && <ImageStage src={src} alt="photo" overlay={overlay} panEnabled={!ed.drawing} />}
    {kind === "document" && <PdfStage url={src} page={page} onPage={setPage} overlay={() => overlay} />}
  </div><aside className="rv-side">
    <RedactionEditor ed={ed} evidenceId="00000000-0000-0000-0000-000000000000" kind={kind} mime={kind === "document" ? "application/pdf" : null} redactions={[]} canWrite live time={t} page={page} duration={duration}
      detectSource={kind === "video" ? { kind: "video", url: src } : kind === "image" ? { kind: "image", url: src } : kind === "document" ? { kind: "pdf", url: src } : null}
      onSeek={(s) => player.current?.seek(s)} onViewCopy={() => undefined} onChanged={() => undefined} names={{}} />
  </aside></div></div>;
}
createRoot(document.getElementById("root")!).render(<Harness />);
