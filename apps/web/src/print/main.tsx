import React from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import '../lib/globals.css';
import PrintPage from './PrintPage';

createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={new QueryClient()}><PrintPage /></QueryClientProvider>,
);
