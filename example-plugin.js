// Exemplo de plugin Kernelord. Copia para a pasta de plugins (Settings > Plugins & Temas > "Abrir pasta de plugins") e reinicia.
Kernelord.definePlugin({
  name: 'HelloKernel',
  description: 'Escreve uma mensagem na consola quando liga.',
  authors: 'Tu',
  enabledByDefault: false,
  css: '',                 // CSS opcional, aplicado enquanto o plugin estiver ligado
  start() { console.log('[HelloKernel] ligado'); },
  stop() { console.log('[HelloKernel] desligado'); }
});
