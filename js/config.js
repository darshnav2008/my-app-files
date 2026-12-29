/**
 * Store configuration (Cloud Mode active — secured by Supabase Auth + RLS).
 * Only the publishable key is placed here (safe for browsers).
 * NEVER put service_role or secret keys in frontend code!
 */
window.STORE_CONFIG = {
  storeName: 'VaultApps',
  storeTagline: 'Personal software hub — clean builds, straight from the maker.',
  ownerLabel: 'Darshi',
  defaultVerifiedText: '',
  supabaseUrl: 'https://lfxjzserzawthptrswgp.supabase.co',
  supabaseAnonKey: 'sb_publishable_UaTLkkv3ggMJyIFs6p6ysA_JPu-ahFu',
  iconBucket: 'app-icons',
  binaryBucket: 'app-binaries',
  // Set true only after deploying store_web/supabase/functions/r2-upload for 2-5 GB+ uploads.
  enableR2Uploads: false,
  r2UploadFunctionUrl: '',
};
