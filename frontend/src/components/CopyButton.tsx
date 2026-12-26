import { useEffect, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';

interface CopyButtonProps {
  text: string;
  label?: string;
  ariaLabel?: string;
  className?: string;
}

let lastAnnouncement = '';

function legacyCopy(text: string): boolean {
  const previousFocus = document.activeElement as HTMLElement | null;
  const field = document.createElement('textarea');
  field.value = text;
  field.setAttribute('readonly', '');
  field.style.cssText = 'position:fixed;inset-block-start:0;opacity:0';
  document.body.append(field);
  field.select();
  try {
    return document.execCommand('copy');
  } finally {
    field.remove();
    previousFocus?.focus?.({ preventScroll: true });
  }
}

export function CopyButton({
  text,
  label = 'Copy',
  ariaLabel,
  className = '',
}: CopyButtonProps) {
  const [status, setStatus] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [liveMessage, setLiveMessage] = useState('');
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  const handleCopy = async () => {
    if (!text) return;
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
    }

    let ok = false;
    try {
      await navigator.clipboard.writeText(text);
      ok = true;
    } catch {
      ok = legacyCopy(text);
    }

    setStatus(ok ? 'copied' : 'failed');
    let msg = ok ? 'Copied' : 'Copy failed';
    if (msg === lastAnnouncement) msg += '\u00A0';
    lastAnnouncement = msg;
    setLiveMessage('');
    requestAnimationFrame(() => setLiveMessage(msg));

    timerRef.current = window.setTimeout(() => {
      setStatus('idle');
      setLiveMessage('');
      timerRef.current = null;
    }, 2000);
  };

  return (
    <span className="relative inline-flex items-center gap-2">
      <button
        type="button"
        onClick={handleCopy}
        aria-label={ariaLabel}
        data-copied={status === 'copied' ? '' : undefined}
        data-failed={status === 'failed' ? '' : undefined}
        className={`inline-flex min-h-[30px] min-w-[30px] items-center gap-1.5 rounded-md border border-[#D6D3CB] bg-white px-2.5 py-1 text-xs font-medium text-[#1C1917] transition-colors hover:bg-[#F2F0EB] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1C1917] dark:border-[#3D3933] dark:bg-[#252320] dark:text-[#F2EFE9] dark:hover:bg-[#2E2B27] dark:focus-visible:outline-[#F2EFE9] ${className}`}
      >
        {status === 'copied' ? (
          <Check className="h-3.5 w-3.5 text-emerald-700 dark:text-emerald-400" aria-hidden="true" />
        ) : (
          <Copy className="h-3.5 w-3.5 text-[#57534E] dark:text-[#A39E93]" aria-hidden="true" />
        )}
        <span>{status === 'copied' ? 'Copied' : status === 'failed' ? 'Failed' : label}</span>
      </button>
      <span
        role="status"
        className={`pointer-events-none sr-only transition-opacity duration-150 ${
          liveMessage ? 'opacity-100' : 'opacity-0'
        }`}
      >
        {liveMessage}
      </span>
    </span>
  );
}
