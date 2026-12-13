import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import {ImageLightboxProvider} from './components/ImageLightbox';
import './index.css';

createRoot(document.getElementById('root')!).render(
  <ImageLightboxProvider>
    <App />
  </ImageLightboxProvider>
);
