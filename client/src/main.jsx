import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import './index.css';
import './workspace.css';
import { CssBaseline } from '@mui/material';
import { BrowserRouter } from 'react-router-dom';
import { Toaster } from 'react-hot-toast';

createRoot(document.getElementById('root')).render(
  <>
    <CssBaseline />
    <BrowserRouter>
      <Toaster
        position="top-right"
        gutter={8}
        containerStyle={{ top: 16, right: 16 }}
        toastOptions={{
          duration: 3000,
          style: {
            maxWidth: 'calc(100vw - 32px)',
            border: '1px solid rgba(148, 163, 184, 0.2)',
            borderRadius: '14px',
            padding: '12px 16px',
            color: '#f8fafc',
            background: '#111827',
            boxShadow: '0 16px 40px rgba(0, 0, 0, 0.35)',
            fontFamily: "'Inter', 'Segoe UI', system-ui, sans-serif",
            fontSize: '13px'
          },
          success: {
            duration: 2200,
            iconTheme: { primary: '#34d399', secondary: '#111827' }
          },
          error: {
            duration: 4500,
            iconTheme: { primary: '#fb7185', secondary: '#111827' }
          },
          loading: { duration: Infinity }
        }}
      />
      <App />
    </BrowserRouter>
  </>,
);
