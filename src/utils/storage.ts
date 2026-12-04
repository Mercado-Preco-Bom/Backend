import { createClient } from '@supabase/supabase-js';
import 'multer';
import path from 'path';

function getSupabaseClient() {
  const supabaseUrl = process.env.SUPABASE_URL;
  const supabasekey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!supabasekey || !supabaseUrl) {
    throw new Error('SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY não configurados no servidor.');
  }
  return createClient(supabaseUrl, supabasekey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });
}

export async function uploadDeliveryProof(
  deliveryId: string,
  file: Express.Multer.File,
): Promise<string> {
  const supabase = getSupabaseClient();
  const bucketName = process.env.SUPABASE_STORAGE_BUCKET || '';
  // tirar isso depois, apenas para testes
  if (bucketName === '') {
    throw new Error(`Falha no armazenamento da variavel do bucket!`);
  }
  const extFromName = path.extname(file.originalname || '').toLowerCase();
  const ext = extFromName || (file.mimetype === 'image/png' ? '.png' : '.jpg');
  const filePath = `${deliveryId}/${Date.now()}${ext}`;

  const { error } = await supabase.storage.from(bucketName).upload(filePath, file.buffer, {
    contentType: file.mimetype || 'image/jpeg',
    upsert: false,
  });

  if (error) {
    throw new Error(`Falha ao enviar foto para o Storage: ${error.message}`);
  }

  const { data } = supabase.storage.from(bucketName).getPublicUrl(filePath);
  return data.publicUrl;
}
