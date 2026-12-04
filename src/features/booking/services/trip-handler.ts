import { ownerError, privateJson, type OwnerAuthorizer } from '@/features/auth/owner-auth';
import { validBookingId } from './admin-booking-query';
import { parseTripChange } from './trip-workflow';
import type { TripRepository } from './trip-repository';

export function createTripHandler(authorize: OwnerAuthorizer, store: Pick<TripRepository, 'change'>) {
  return async (request: Request, context: { params: Promise<{ id: string }> }) => {
    try {
      const owner = await authorize(request);
      if (owner instanceof Response) return owner;
      const { id } = await context.params;
      if (!validBookingId(id)) return ownerError(400, 'VALIDATION_ERROR', 'Mã yêu cầu không hợp lệ.');
      if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
        return ownerError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Vui lòng gửi dữ liệu JSON.');
      }
      const reader = request.body?.getReader();
      if (!reader) return ownerError(400, 'VALIDATION_ERROR', 'Thông tin trạng thái không hợp lệ.');
      let size = 0;
      const chunks: Uint8Array[] = [];
      let input;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > 2048) { await reader.cancel(); return ownerError(413, 'PAYLOAD_TOO_LARGE', 'Lý do hủy quá dài.'); }
          chunks.push(value);
        }
        input = parseTripChange(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch { return ownerError(400, 'VALIDATION_ERROR', 'Thông tin trạng thái không hợp lệ.'); }
      if (!input) return ownerError(400, 'VALIDATION_ERROR', 'Vui lòng kiểm tra trạng thái và nhập lý do hủy từ 2 đến 300 ký tự.');
      const result = await store.change(id, input, owner.uid);
      if (result.kind === 'missing') return ownerError(404, 'NOT_FOUND', 'Không tìm thấy cuốc xe.');
      if (result.kind === 'conflict') return ownerError(409, 'TRIP_STATUS_CONFLICT', 'Trạng thái chuyến đã thay đổi hoặc thao tác không hợp lệ. Vui lòng tải lại.');
      return privateJson({ success: true, data: result.data });
    } catch {
      console.error('[trip-status] Unable to update trip');
      return ownerError(503, 'SERVICE_UNAVAILABLE', 'Chưa thể cập nhật chuyến xe. Vui lòng thử lại.');
    }
  };
}
