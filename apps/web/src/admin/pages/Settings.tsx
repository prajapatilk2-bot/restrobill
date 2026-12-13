import React, { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { settings as settingsApi, whatsapp } from '../../lib/api';
import { Button, Input } from '../../components';

export default function SettingsPage() {
  const qc = useQueryClient();
  const { data, isLoading } = useQuery({ queryKey: ['settings'], queryFn: settingsApi.get });
  const [form, setForm] = useState<Record<string, string | number>>({});
  const [waQr, setWaQr] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: () => settingsApi.update(form as Parameters<typeof settingsApi.update>[0]),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['settings'] }); toast.success('Settings saved'); },
    onError: (e: Error) => toast.error(e.message),
  });

  const field = (key: string, label: string, type = 'text') => {
    const val = form[key] !== undefined ? form[key] : ((data as unknown as Record<string, unknown>)?.[key] ?? '');
    return (
      <Input key={key} label={label} type={type} value={String(val)}
        onChange={(e) => setForm((f) => ({ ...f, [key]: type === 'number' ? Number(e.target.value) : e.target.value }))}
      />
    );
  };

  if (isLoading) return <div className="p-6 text-gray-500">Loading…</div>;

  return (
    <div className="p-6 max-w-2xl space-y-6">
      <h1 className="text-2xl font-bold text-gray-900">Settings</h1>

      {/* Restaurant info */}
      <section className="bg-white rounded-xl border p-5 space-y-4">
        <h2 className="font-semibold">Restaurant Info</h2>
        {field('restaurantName', 'Restaurant Name')}
        {field('address', 'Address')}
        {field('phone', 'Phone')}
        {field('gstin', 'GSTIN')}
      </section>

      {/* Tax & charges */}
      <section className="bg-white rounded-xl border p-5 space-y-4">
        <h2 className="font-semibold">Tax & Charges</h2>
        <p className="text-xs text-gray-500">Enter as basis points: 250 = 2.50%, 500 = 5.00%</p>
        {field('cgstRate', 'CGST Rate (basis pts)', 'number')}
        {field('sgstRate', 'SGST Rate (basis pts)', 'number')}
        {field('serviceChargeRate', 'Service Charge Rate (basis pts)', 'number')}
      </section>

      {/* UPI */}
      <section className="bg-white rounded-xl border p-5 space-y-4">
        <h2 className="font-semibold">UPI Payment</h2>
        {field('upiId', 'UPI ID (e.g. restaurant@upi)')}
        {field('upiName', 'UPI Display Name')}
      </section>

      {/* Printer */}
      <section className="bg-white rounded-xl border p-5 space-y-4">
        <h2 className="font-semibold">Printer</h2>
        <div>
          <label className="text-sm font-medium text-gray-700">Printer Type</label>
          <select
            value={form['printerType'] !== undefined ? String(form['printerType']) : (data?.printerType ?? 'network')}
            onChange={(e) => setForm((f) => ({ ...f, printerType: e.target.value }))}
            className="mt-1 w-full border border-gray-300 rounded-lg px-3 py-2 text-sm"
          >
            <option value="network">Network (IP:9100)</option>
            <option value="usb">USB (Windows port)</option>
          </select>
        </div>
        {field('printerHost', 'Printer IP Address')}
        {field('printerPort', 'Printer Port', 'number')}
        {field('printerWidth', 'Paper Width (chars: 32=2", 48=3")', 'number')}
      </section>

      {/* WhatsApp */}
      <section className="bg-white rounded-xl border p-5 space-y-4">
        <h2 className="font-semibold">WhatsApp Bridge</h2>
        <p className="text-xs text-gray-500">
          Uses Baileys 7.x. Session stored locally. NOT TESTED ON REAL DEVICE.
        </p>
        <Button variant="secondary" onClick={async () => {
          const r = await whatsapp.qr();
          setWaQr(r.qrDataUrl);
        }}>Refresh QR</Button>
        {waQr && <img src={waQr} alt="WhatsApp QR" className="w-48 h-48 rounded border" />}
        {!waQr && <p className="text-sm text-gray-400">No QR available – already connected or not started yet</p>}
      </section>

      <Button onClick={() => save.mutate()} loading={save.isPending} size="lg">
        Save Settings
      </Button>
    </div>
  );
}
