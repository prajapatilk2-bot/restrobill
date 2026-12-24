import React, { useState, useRef, useEffect, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import { attendance } from '../../lib/api';
import { Button, Input } from '../../components';

declare global {
  var BarcodeDetector: any;
  interface Window {
    BarcodeDetector: any;
  }
}

export default function AttendancePhonePage() {
  const navigate = useNavigate();
  const [stage, setStage] = useState<'login'|'punch'>('login');
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  const [scanning, setScanning] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [lastPunch, setLastPunch] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);

  // ═══ Login ═══

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: pin, pin }),
      });
      if (!res.ok) throw new Error('Invalid PIN');
      navigate('/waiter/attendance');
      setStage('punch');
    } catch {
      setError('Invalid PIN. Try again.');
    }
  };

  // ═══ Camera ═══

  const startCamera = useCallback(async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment', width: 1280, height: 720 },
      });
      streamRef.current = stream;
      if (videoRef.current) videoRef.current.srcObject = stream;
      setScanning(true);
      setCameraError(null);
      scanQR();
    } catch (e: any) {
      setCameraError(e.message || 'Camera access denied');
      setScanning(false);
    }
  }, []);

  const stopCamera = useCallback(() => {
    setScanning(false);
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) videoRef.current.srcObject = null;
  }, []);

  useEffect(() => {
    return () => stopCamera();
  }, [stopCamera]);

  // ═══ QR scanning ═══

  const scanQR = useCallback(() => {
    if (!scanning || !videoRef.current) return;

    const tryBarcodeDetector = async () => {
      if (typeof BarcodeDetector !== 'undefined') {
        try {
          const detector = new BarcodeDetector({ formats: ['qr_code'] });
          const results = await detector.detect(videoRef.current!);
          if (results.length > 0) {
            handlePunch(results[0].rawValue);
            return;
          }
        } catch { /* fall through to jsQR */ }
      }
      // jsQR fallback
      try {
        const canvas = document.createElement('canvas');
        canvas.width = videoRef.current!.videoWidth;
        canvas.height = videoRef.current!.videoHeight;
        const ctx = canvas.getContext('2d')!;
        ctx.drawImage(videoRef.current!, 0, 0);
        const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
        // jsQR is loaded globally via the index.html script
        const code = (window as any).jsQR?.(imageData);
        if (code) {
          handlePunch(code.data);
          return;
        }
      } catch { /* ignore */ }
      requestAnimationFrame(scanQR);
    };
    tryBarcodeDetector();
  }, [scanning]);

  // ═══ Punch ═══

  const handlePunch = async (tokenHash: string) => {
    stopCamera();
    try {
      const res = await attendance.createPunch({
        staff_id: pin,
        type: 'check_in',
        punch_id: crypto.randomUUID(),
        qr_token_hash: tokenHash,
        latitude: null,
        longitude: null,
        accuracy: null,
        device_id: 'phone-browser',
      });
      setLastPunch(`Checked in at ${new Date().toLocaleTimeString()}`);
      setScanning(false);
      setTimeout(() => setStage('punch'), 2000);
    } catch (e: any) {
      setError(e.message || 'Punch failed');
      setScanning(true);
      scanQR();
    }
  };

  const handleManualPunch = async (type: 'check_in' | 'check_out') => {
    try {
      await attendance.createPunch({
        staff_id: pin,
        type,
        punch_id: crypto.randomUUID(),
        qr_token_hash: null,
        latitude: null,
        longitude: null,
        accuracy: null,
        device_id: 'phone-browser',
      });
      setLastPunch(`${type.replace('_', ' ')} recorded`);
      setTimeout(() => setLastPunch(null), 3000);
    } catch (e: any) {
      setError(e.message || 'Punch failed');
    }
  };

  // ═══ Render ═══

  if (stage === 'login') {
    return (
      <div className="flex flex-col items-center justify-center h-screen gap-4 p-6 bg-gray-50">
        <div className="bg-white rounded-xl shadow p-8 w-full max-w-md">
          <h1 className="text-2xl font-bold text-gray-900 mb-2">Staff check-in</h1>
          <p className="text-gray-600 text-sm mb-6">Enter your staff PIN</p>
          <form onSubmit={handleLogin} className="space-y-3">
            <Input label="Staff PIN" type="password" value={pin} onChange={(e) => setPin(e.target.value)} />
            <Button className="w-full" onClick={(e) => handleLogin(e)}>Continue</Button>
          </form>
          {error && <p className="text-red-600 text-sm">{error}</p>}
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-screen bg-gray-50">
      <div className="p-4 bg-white border-b flex items-center justify-between">
        <h1 className="text-lg font-bold text-gray-900">Check in / out</h1>
        <Button variant="ghost" size="sm" onClick={() => navigate('/waiter')}>Back to tables</Button>
      </div>

      <div className="flex-1 p-6 space-y-6">
        {cameraError && (
          <div className="bg-red-50 border border-red-200 rounded-lg p-4">
            <p className="text-red-700 text-sm">{cameraError}</p>
            <p className="text-xs text-red-600 mt-1">Camera access is required for QR scanning. You can still punch manually below.</p>
          </div>
        )}

        <div className="bg-white rounded-xl shadow p-6">
          <h2 className="text-sm font-semibold text-gray-600 uppercase tracking-wider mb-4">Scan QR code</h2>
          <div className="aspect-video bg-black rounded-lg overflow-hidden relative mb-4">
            <video
              ref={videoRef}
              autoPlay
              playsInline
              className="w-full h-full object-cover"
              style={{ display: scanning ? 'block' : 'none' }}
            />
            {!scanning && <div className="absolute inset-0 flex flex-col items-center justify-center text-gray-400">
              <p className="text-sm">Camera not active</p>
            </div>}
          </div>
          <div className="flex gap-3">
            <Button
              onClick={startCamera}
              disabled={scanning || Boolean(cameraError)}
              className="flex-1"
            >
              {scanning ? 'Scanning…' : 'Start camera'}
            </Button>
            {scanning && (
              <Button variant="danger" size="sm" onClick={stopCamera}>Stop</Button>
            )}
          </div>
          <p className="text-xs text-gray-500 text-center">
            Point the phone camera at the QR code displayed at the check-in location.
          </p>
        </div>

        <div className="bg-white rounded-xl shadow p-6">
          <h2 className="text-sm font-semibold text-gray-600 uppercase tracking-wider mb-4">Manual punch</h2>
          <div className="flex gap-3">
            <Button className="flex-1" onClick={() => handleManualPunch('check_in')}>Check in</Button>
            <Button variant="ghost" className="flex-1" onClick={() => handleManualPunch('check_out')}>Check out</Button>
          </div>
          <p className="text-xs text-gray-500 text-center">
            Use manual punch if the camera is unavailable or the QR code cannot be scanned.
          </p>
        </div>

        {lastPunch && (
          <div className="bg-green-50 border border-green-200 rounded-lg p-4">
            <p className="text-green-700 text-sm font-medium">{lastPunch}</p>
          </div>
        )}
        {error && <p className="text-red-600 text-sm">{error}</p>}
      </div>
    </div>
  );
}
