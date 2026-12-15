import { type PointerEvent, useRef, useState } from "react";

export type SignatureInput = { method: "pad"; image: string; save: boolean } | { method: "reused" } | { method: "none" };
type Mode = "pad" | "reused" | "none";

/** Works with a finger, a stylus, a mouse or a USB pen tablet. onChange receives null while nothing valid is chosen. */
export function SignatureField({ hasSaved, allowNone, onChange }: { hasSaved: boolean; allowNone: boolean; onChange: (s: SignatureInput | null) => void }) {
  const [mode, setMode] = useState<Mode>("pad");
  const [save, setSave] = useState(false);
  const [drawn, setDrawn] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const length = useRef(0);

  const report = (m: Mode, isDrawn: boolean, keep: boolean) =>
    onChange(m === "pad" ? (isDrawn ? { method: "pad", image: canvas.current!.toDataURL("image/png"), save: keep } : null) : { method: m });
  const choose = (m: Mode) => { setMode(m); if (m !== "pad") { setDrawn(false); length.current = 0; } report(m, false, save); };
  const point = (e: PointerEvent<HTMLCanvasElement>) => {
    const c = e.currentTarget, r = c.getBoundingClientRect();
    return [(e.clientX - r.left) * (c.width / r.width), (e.clientY - r.top) * (c.height / r.height)] as const;
  };
  function down(e: PointerEvent<HTMLCanvasElement>) {
    if (!e.isPrimary || e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const g = e.currentTarget.getContext("2d")!;
    g.lineWidth = 4; g.lineCap = g.lineJoin = "round"; g.strokeStyle = "#0f1f3d";
    g.beginPath(); g.moveTo(...point(e));
    drawing.current = true;
  }
  function move(e: PointerEvent<HTMLCanvasElement>) {
    if (!drawing.current || !e.isPrimary) return;
    const g = e.currentTarget.getContext("2d")!;
    g.lineTo(...point(e)); g.stroke();
    length.current += Math.hypot(e.movementX, e.movementY) || 1;
  }
  function up() {
    if (!drawing.current) return;
    drawing.current = false;
    const ok = length.current > 25; // an accidental tap is not a signature
    setDrawn(ok); report("pad", ok, save);
  }
  function clear() {
    const c = canvas.current!;
    c.getContext("2d")!.clearRect(0, 0, c.width, c.height);
    length.current = 0; setDrawn(false); report("pad", false, save);
  }
  return (
    <fieldset className="sign">
      <legend>Signature de l’employé</legend>
      <div className="segmented" role="group" aria-label="Mode de signature">
        <button type="button" aria-pressed={mode === "pad"} onClick={() => choose("pad")}>Signer maintenant</button>
        {hasSaved && <button type="button" aria-pressed={mode === "reused"} onClick={() => choose("reused")}>Signature enregistrée</button>}
        {allowNone && <button type="button" aria-pressed={mode === "none"} onClick={() => choose("none")}>Plus tard</button>}
      </div>
      {mode === "pad" && <>
        <div className="pad">
          <canvas ref={canvas} width={1000} height={320} aria-label="Zone de signature" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} />
          {!drawn && <span aria-hidden="true">Signez ici</span>}
        </div>
        <div className="sign-foot">
          <label className="check"><input type="checkbox" checked={save} onChange={(e) => { setSave(e.target.checked); report("pad", drawn, e.target.checked); }} />
            {hasSaved ? "Remplacer la signature enregistrée" : "Enregistrer pour les prochains mois"}</label>
          <button type="button" className="link" onClick={clear}>Effacer</button>
        </div>
      </>}
      {mode === "reused" && <p className="muted">Le reçu indiquera « signature réutilisée » : l’employé n’a pas signé ce mois-ci.</p>}
      {mode === "none" && <p className="muted">Le paiement sera marqué « à signer ».</p>}
    </fieldset>
  );
}
