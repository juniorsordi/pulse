# Deploy na Vercel com Turso e S3

Usa o `Dockerfile.vercel` (Container Runtime da Vercel, em beta). WhatsApp por QR Code fica desativado.

## 1. Turso
Crie um banco (de preferência em região próxima à das funções) e um token.

## 2. S3
- Bucket em `sa-east-1`, com o bloqueio de acesso público ligado.
- Usuário IAM só com `s3:PutObject`, `s3:GetObject`, `s3:DeleteObject` e `s3:ListBucket` nesse bucket
  (sem `ListBucket`, arquivo inexistente volta como 403 em vez de 404).

Não é preciso configurar CORS: o navegador não fala direto com o bucket.

## 3. Variáveis de ambiente na Vercel

| Variável | Valor |
| --- | --- |
| `PORT` | `3000` |
| `TURSO_DATABASE_URL` | `libsql://...` |
| `TURSO_AUTH_TOKEN` | token do banco |
| `PULSO_SECRET_KEY` | 64 caracteres hex (`openssl rand -hex 32`). Guarde uma cópia. |
| `PULSO_SETUP_TOKEN` | código para criar a primeira conta |
| `PULSO_PUBLIC_URL` | endereço público do sistema |
| `PULSO_TRUST_PROXY` | `1` |
| `PULSO_S3_BUCKET` | nome do bucket |
| `PULSO_S3_REGION` | `sa-east-1` |
| `PULSO_S3_ACCESS_KEY_ID` | chave do usuário IAM |
| `PULSO_S3_SECRET_ACCESS_KEY` | segredo do usuário IAM |
| `VERCEL_SUPPORT_LARGE_REQUEST_BODY` | `1` (exames de até 8 MB; recurso em beta) |

## Limitações
- O Radar SUS grava em `/tmp`: a base some quando a instância para.
- O limite de tentativas de login e outros caches em memória valem por instância.
- Cada instância nova roda as verificações de tabelas no banco; a primeira resposta pode demorar.
- Arquivos de uma instalação local não são migrados automaticamente.
