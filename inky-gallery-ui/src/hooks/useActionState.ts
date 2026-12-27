import { useRef, useState } from 'react';
import { extractErrorMessage } from '@/lib/error';

export function useActionState() {
  const running = useRef(false);
  const [writing, setWriting] = useState(false);
  const [busyMessage, setBusyMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const runAction = async (message: string, action: () => Promise<void>, options?: { writesDisplay: boolean }) => {
    if (running.current) return false;
    running.current = true;
    setWriting(Boolean(options?.writesDisplay));
    setBusyMessage(message);
    setErrorMessage(null);
    try {
      await action();
      return true;
    } catch (error) {
      setErrorMessage(extractErrorMessage(error));
      return false;
    } finally {
      running.current = false;
      setWriting(false);
      setBusyMessage(null);
    }
  };

  return {
    busyMessage, writing,
    errorMessage,
    setErrorMessage,
    runAction,
  };
}
