import { useEffect, useRef, useState } from 'react';
import { Modal } from './ui';

/** Read barcodes with the device camera. Needs HTTPS (or localhost) and camera permission. */
export function CameraScanner({ onCode, onClose, status }) {
  const video = useRef(null);
  const handler = useRef(onCode);
  const [error, setError] = useState('');
  handler.current = onCode;

  useEffect(() => {
    let controls;
    let closed = false;
    let last = { code: '', at: 0 };
    (async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error('The camera needs a secure (https) address.');
        const { BrowserMultiFormatReader } = await import('@zxing/browser');
        if (closed) return;
        const started = await new BrowserMultiFormatReader().decodeFromConstraints(
          { video: { facingMode: 'environment' } }, video.current, (result) => {
            if (!result) return;
            const code = result.getText();
            // The same label stays in view for many frames; count it once until it leaves for 2 seconds.
            const repeat = code === last.code && Date.now() - last.at < 2000;
            last = { code, at: Date.now() };
            if (!repeat) handler.current(code);
          });
        if (closed) started.stop(); else controls = started;
      } catch (e) {
        if (!closed) setError(e.name === 'NotAllowedError' ? 'Camera permission was refused.' : e.message || 'No camera is available.');
      }
    })();
    return () => { closed = true; controls?.stop(); };
  }, []);

  return (
    <Modal title="Scan with camera" onClose={onClose}>
      {error ? <p className="error">{error}</p> : <video ref={video} className="camera" muted playsInline />}
      <p className="muted" role="status">{status || 'Hold the barcode inside the picture.'}</p>
    </Modal>
  );
}

/** Printable shelf/tag labels. */
export function Labels({ products, onClose }) {
  const [copies, setCopies] = useState(1);
  const sheet = useRef(null);
  const count = Math.min(100, Math.max(1, Number(copies) || 1));
  useEffect(() => {
    import('jsbarcode').then(({ default: draw }) => {
      sheet.current?.querySelectorAll('svg[data-code]').forEach((svg) =>
        draw(svg, svg.dataset.code, { format: 'CODE128', height: 40, width: 1.5, fontSize: 12, margin: 4 }));
    });
  }, [products, count]);
  return (
    <Modal title="Barcode labels" onClose={onClose}>
      <div className="bar no-print">
        <label>Copies of each<input type="number" min="1" max="100" value={copies} onChange={(e) => setCopies(e.target.value)} /></label>
        <button onClick={() => window.print()}>Print labels</button>
      </div>
      <div className="labels" ref={sheet}>
        {products.flatMap((p) => Array.from({ length: count }, (_, i) => (
          <figure key={`${p.id}-${i}`}>
            <figcaption>{p.name} {p.size} · ₹{p.price}</figcaption>
            <svg data-code={p.barcode} />
          </figure>
        )))}
      </div>
    </Modal>
  );
}
