/* Configuración del asistente de IA.
 * proxy: URL del intermediario que guarda la clave del servicio de IA (ver tools/ai-proxy/LEEME.md).
 *        Déjalo vacío para usar el modo administrador (clave propia guardada en el navegador).
 * accessCode: déjalo vacío; cada usuario lo introduce en Ajustes si el intermediario lo exige.
 */
window.DPH_AI_CONFIG = {
  proxy: '',
  model: 'claude-sonnet-5-5'
};
