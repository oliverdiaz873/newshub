import { MediaController } from './media.controller';

function mockRes() {
  const res: Record<string, jest.Mock> = {
    setHeader: jest.fn(),
    status: jest.fn(),
    json: jest.fn(),
    send: jest.fn(),
    sendFile: jest.fn(),
  };
  res.status.mockReturnValue(res);
  res.json.mockReturnValue(res);
  return res;
}

describe('MediaController.content (delivery branches)', () => {
  it('serves local deliveries via sendFile with the public cache headers', async () => {
    const service = {
      readAsset: jest.fn(async () => ({
        mime: 'image/png',
        delivery: { kind: 'file' as const, absolutePath: '/tmp/x/a.png' },
      })),
    };
    const controller = new MediaController(service as never);
    const res = mockRes();
    await controller.content('id-1', res as never);
    expect(res.setHeader).toHaveBeenCalledWith('Content-Type', 'image/png');
    expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'public, max-age=31536000, immutable');
    expect(res.sendFile).toHaveBeenCalledWith('/tmp/x/a.png');
    expect(res.send).not.toHaveBeenCalled();
  });

  it('serves object-store deliveries via send(bytes) with the same headers', async () => {
    const bytes = Buffer.from('img-bytes');
    const service = {
      readAsset: jest.fn(async () => ({
        mime: 'image/webp',
        delivery: { kind: 'bytes' as const, bytes },
      })),
    };
    const controller = new MediaController(service as never);
    const res = mockRes();
    await controller.content('id-2', res as never);
    expect(res.setHeader).toHaveBeenCalledWith('Content-Type', 'image/webp');
    expect(res.send).toHaveBeenCalledWith(bytes);
    expect(res.sendFile).not.toHaveBeenCalled();
  });

  it('answers the standard 404 problem body when the asset is absent', async () => {
    const service = { readAsset: jest.fn(async () => null) };
    const controller = new MediaController(service as never);
    const res = mockRes();
    await controller.content('missing', res as never);
    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'not_found' }));
    expect(res.send).not.toHaveBeenCalled();
    expect(res.sendFile).not.toHaveBeenCalled();
  });

  it('propagates provider failures instead of masking them as 404', async () => {
    const boom = new Error('[storage] S3 GET failed with status 403.');
    const service = {
      readAsset: jest.fn(async () => {
        throw boom;
      }),
    };
    const controller = new MediaController(service as never);
    const res = mockRes();
    await expect(controller.content('id-3', res as never)).rejects.toThrow(boom);
    expect(res.send).not.toHaveBeenCalled();
    expect(res.sendFile).not.toHaveBeenCalled();
  });
});
