import { pinProblem } from '@restrobill/shared';
import React, { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { setupApi, auth as authApi, settings as settingsApi, cloudSync } from '../../lib/api';
import { useAuthStore } from '../../lib/auth-store';
import { Button, Spinner } from '../../components';

const box = 'w-full border border-gray-300 rounded-lg px-3 py-3 text-base';
const STEPS = ['New PIN', 'Your restaurant', 'Printer', 'Cloud (optional)', 'Share with staff'];

export function ShareBlock({ info }: { info: { urls: { admin: string; pos: string; waiter: string; kitchen: string }; waiterQr: string } }) {
  return (
    <div className="space-y-4" data-testid="share-block">
      <div className="flex flex-col sm:flex-row gap-5 items-center">
        <img src={info.waiterQr} alt="QR code for the waiter app" className="w-56 h-56 rounded-lg border" data-testid="waiter-qr" />
        <div className="space-y-2 text-sm">
          <div className="font-semibold text-base">Waiter phones</div>
          <p>Point the phone camera at the square, then open the link.</p>
          <div className="font-mono text-base break-all" data-testid="waiter-url">{info.urls.waiter}</div>
          <ol className="list-decimal ml-5 text-gray-700 space-y-1 pt-2">
            <li><b>Android (Chrome):</b> menu ⋮ → <b>Add to Home screen</b>.</li>
            <li><b>iPhone (Safari):</b> Share button → <b>Add to Home Screen</b>.</li>
            <li>The phone must be on the <b>same Wi-Fi</b> as this PC.</li>
          </ol>
        </div>
      </div>
      <div className="text-sm text-gray-700">
        <div>Kitchen screen (tablet in the kitchen): <span className="font-mono">{info.urls.kitchen}</span></div>
        <div>Cashier screen (POS): <span className="font-mono">{info.urls.pos}</span></div>
        <div>Admin: <span className="font-mono">{info.urls.admin}</span></div>
      </div>
    </div>
  );
}

export default function WelcomePage() {
  const { data: info, isLoading } = useQuery({ queryKey: ['setup-info'], queryFn: setupApi.info });
  const { login } = useAuthStore();
  const [step, setStep] = useState(0);
  const [pin, setPin] = useState('');
  const [pin2, setPin2] = useState('');
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [phone, setPhone] = useState('');
  const [cloudUrl, setCloudUrl] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [setupKey, setSetupKey] = useState('');
  const [printerLink, setPrinterLink] = useState('/admin/settings');

  useEffect(() => { if (info && !name) setName(info.restaurantName); }, [info]);
  // use the new Printer Setup screen when this version has one
  useEffect(() => {
    const t = localStorage.getItem('token');
    if (step === 2 && t) fetch('/api/print/setup', { headers: { Authorization: `Bearer ${t}` } }).then((r) => { if (r.ok) setPrinterLink('/admin/printers'); }).catch(() => undefined);
  }, [step]);

  if (isLoading || !info) return <div className="flex items-center justify-center h-screen"><Spinner size={40} /></div>;

  const doneAlready = !info.needsSetup && step === 0;

  const savePin = async () => {
    const problem = pinProblem(pin, info.pinLength ?? 6);
    if (problem) return toast.error(problem);
    if (pin !== pin2) return toast.error('The two PINs are not the same.');
    setBusy(true);
    try {
      const users = await authApi.listUsers();
      const admin = users.find((u) => u.role === 'admin' && u.isActive);
      if (!admin) throw new Error('No administrator found.');
      await login(admin.id, '0000', info.setupKeyRequired ? setupKey : undefined); // only works while the default PIN is still in place (on the cloud the setup key is needed too)
      await authApi.changeMyPin(pin);
      await login(admin.id, pin);
      toast.success('Your new PIN is saved. Do not forget it!');
      setStep(1);
    } catch (e) {
      toast.error(`${(e as Error).message}. If setup was already done, log in normally.`);
    } finally { setBusy(false); }
  };

  const saveRestaurant = async () => {
    if (name.trim().length < 2) return toast.error('Please type the restaurant name.');
    setBusy(true);
    try {
      await settingsApi.update({ restaurantName: name.trim(), address: address.trim(), phone: phone.trim() });
      setStep(2);
    } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); }
  };

  const pair = async () => {
    if (!cloudUrl.trim() || !code.trim()) return toast.error('Type the cloud address and the pairing code, or press Skip.');
    setBusy(true);
    try { await cloudSync.pair(cloudUrl.trim(), code.trim()); toast.success('Linked to the cloud'); setStep(4); }
    catch (e) { toast.error((e as Error).message); } finally { setBusy(false); }
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-brand-50 to-orange-50 p-4 flex items-start sm:items-center justify-center">
      <div className="bg-white rounded-2xl shadow-xl p-6 sm:p-8 w-full max-w-2xl space-y-6" data-testid="welcome">
        <div>
          <div className="text-3xl">🍽️</div>
          <h1 className="text-2xl font-bold text-gray-900">Welcome to RestroBill</h1>
          <p className="text-gray-500 text-sm">Version {info.version} · 5 short steps</p>
        </div>

        <ol className="flex gap-2 text-xs">
          {STEPS.map((s, i) => (
            <li key={s} className={`flex-1 rounded-full px-2 py-1 text-center ${i === step ? 'bg-brand-500 text-white font-semibold' : i < step ? 'bg-green-100 text-green-800' : 'bg-gray-100 text-gray-500'}`}>
              {i < step ? '✓ ' : ''}{s}
            </li>
          ))}
        </ol>

        {doneAlready && (
          <div className="space-y-3" data-testid="already-done">
            <p className="text-gray-700">This PC is already set up.</p>
            <Button onClick={() => setStep(4)}>Show the staff link and QR code</Button>
            <a className="block text-brand-600 underline text-sm" href="/admin/dashboard">Go to Admin</a>
          </div>
        )}

        {!doneAlready && step === 0 && (
          <div className="space-y-4">
            <h2 className="text-lg font-semibold">Step 1 – Choose your own PIN</h2>
            <p className="text-sm text-gray-600">The PIN <b>0000</b> that came with RestroBill is not safe. Choose a new PIN ({info.pinLength ?? 6} digits) for the Admin. This step cannot be skipped.</p>
            {info.setupKeyRequired && (
              <input className={box} type="password" autoComplete="off" placeholder="Setup key (from Render: Environment, SETUP_KEY)" aria-label="Setup key" data-testid="welcome-setup-key" value={setupKey} onChange={(e) => setSetupKey(e.target.value)} />
            )}
            <input className={box} type="password" inputMode="numeric" maxLength={info.pinLength ?? 6} placeholder="New PIN" aria-label="New PIN" data-testid="new-pin" value={pin} onChange={(e) => setPin(e.target.value)} />
            <input className={box} type="password" inputMode="numeric" maxLength={info.pinLength ?? 6} placeholder="Type the new PIN again" aria-label="New PIN again" data-testid="new-pin-2" value={pin2} onChange={(e) => setPin2(e.target.value)} />
            <Button size="lg" loading={busy} data-testid="save-pin" onClick={savePin}>Save PIN and continue</Button>
          </div>
        )}

        {step === 1 && (
          <div className="space-y-4">
            <h2 className="text-lg font-semibold">Step 2 – Your restaurant</h2>
            <input className={box} placeholder="Restaurant name" aria-label="Restaurant name" data-testid="restaurant-name" value={name} onChange={(e) => setName(e.target.value)} />
            <input className={box} placeholder="Address (printed on the bill)" aria-label="Address" value={address} onChange={(e) => setAddress(e.target.value)} />
            <input className={box} placeholder="Phone (printed on the bill)" aria-label="Phone" value={phone} onChange={(e) => setPhone(e.target.value)} />
            <Button size="lg" loading={busy} data-testid="save-restaurant" onClick={saveRestaurant}>Save and continue</Button>
          </div>
        )}

        {step === 2 && (
          <div className="space-y-4">
            <h2 className="text-lg font-semibold">Step 3 – Printer</h2>
            <p className="text-sm text-gray-600">Choose the printer for kitchen tickets and bills. You can also do this later in Admin.</p>
            <a className="inline-block px-4 py-3 rounded-lg bg-brand-500 text-white" href={printerLink} target="_blank" rel="noreferrer" data-testid="open-printer-setup">Open printer setup</a>
            <div className="flex gap-3">
              <Button size="lg" data-testid="printer-next" onClick={() => setStep(3)}>Next</Button>
              <Button size="lg" variant="secondary" onClick={() => setStep(3)}>Skip for now</Button>
            </div>
          </div>
        )}

        {step === 3 && (
          <div className="space-y-4">
            <h2 className="text-lg font-semibold">Step 4 – Link to the cloud <span className="text-sm font-normal text-gray-500">(optional)</span></h2>
            <p className="text-sm text-gray-600">If you have a cloud server, type its address and the pairing code from the owner page. You can skip this.</p>
            <input className={box} placeholder="Cloud address, e.g. https://your-name.onrender.com" aria-label="Cloud address" value={cloudUrl} onChange={(e) => setCloudUrl(e.target.value)} />
            <input className={box + ' font-mono'} placeholder="Pairing code" aria-label="Pairing code" value={code} onChange={(e) => setCode(e.target.value)} />
            <div className="flex gap-3">
              <Button size="lg" loading={busy} onClick={pair}>Link this PC</Button>
              <Button size="lg" variant="secondary" data-testid="skip-cloud" onClick={() => setStep(4)}>Skip</Button>
            </div>
          </div>
        )}

        {step === 4 && (
          <div className="space-y-4">
            <h2 className="text-lg font-semibold">Step 5 – Share with your staff</h2>
            <ShareBlock info={info} />
            <a href="/admin/dashboard" className="inline-block px-5 py-3 rounded-lg bg-brand-500 text-white" data-testid="finish-setup">Finish – open Admin</a>
          </div>
        )}
      </div>
    </div>
  );
}
