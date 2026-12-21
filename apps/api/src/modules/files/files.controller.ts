import { Controller, Inject, Req, Res } from '@nestjs/common'
import type { FastifyReply } from 'fastify'
import { AppError, allow, check, list, text } from '../../domain/core.ts'
import { uploadFile } from './file-assets.ts'
import { original, exported } from './file-delivery.ts'
import { Jobs } from '../jobs/public.ts'
import { Store } from '../../infrastructure/storage/store.ts'
import { header } from '../../http/common.ts'
import { ApiPost, Call } from '../../http/routes.ts'
import type { ApiRequest, MemberCall } from '../../http/types.ts'

function filename(req: ApiRequest) {
  try {
    return decodeURIComponent(header(req, 'x-mira-name') || '')
  } catch {
    throw new AppError('原件名称格式不正确')
  }
}

@Controller('api/files')
export class FilesController {
  @Inject(Store) private readonly store!: Store
  @Inject(Jobs) private readonly jobs!: Jobs

  @ApiPost('upload', { access: 'upload' })
  upload(@Req() req: ApiRequest, @Call() { user, ticket, login, signal }: MemberCall) {
    check(req.headers['content-type'] === 'application/octet-stream', '需要原始文件', 415)
    return uploadFile(
      this.store,
      {
        team: header(req, 'x-mira-team') || '',
        actor: user,
        login,
        name: filename(req),
        kind: header(req, 'x-mira-kind') || '',
        textHash: header(req, 'x-mira-text-sha256') || '',
        size: Number(req.headers['content-length']),
      },
      req.raw.iterator({ destroyOnReturn: false }),
      signal,
      () => allow(this.store.session(ticket) === user),
    )
  }

  @ApiPost('discard')
  discard(@Call() { login, user, input }: MemberCall) {
    const ids = list(input.uploads, (v) => text(v), 16)
    const remove = this.store.db.prepare(
      "DELETE FROM fileAssets WHERE id=? AND actor=? AND login=? AND target=''",
    )
    this.store.atomic(() => {
      for (const id of ids) remove.run(id, user, login)
    })
    return { ok: true }
  }

  @ApiPost(['original', 'export'])
  async download(
    @Call() { user, ticket, input, signal, url }: MemberCall,
    @Req() req: ApiRequest,
    @Res() reply: FastifyReply,
  ) {
    const read = url.pathname === '/api/files/original' ? original : exported
    const valid = () => allow(this.store.session(ticket) === user, '登录已失效，请重新登录')
    const { name, bytes, verify } = await read(this.jobs, user, input, signal, valid)
    // A grant can be revoked during the last commit. Recheck before sending
    // the first byte, including when the object was already cached.
    if (this.store.control) await this.store.control.flush()
    verify()
    req.mira.delivered = true
    const safe = encodeURIComponent(
      Buffer.from(name)
        .toString('utf8')
        .replace(/[\\/\x00-\x1f\x7f]/g, '_'),
    ).replace(/['()*]/g, (s) => '%' + s.charCodeAt(0).toString(16))
    reply
      .type('application/octet-stream')
      .header('Content-Disposition', "attachment; filename*=UTF-8''" + safe)
      .header('Content-Security-Policy', "default-src 'none'; sandbox")
      .send(Buffer.from(bytes))
  }
}
