import fs from 'fs/promises'
import { revalidatePath } from 'next/cache'
import { sql } from '@/lib/db'
import { saveFileToDisk } from '@/lib/file-storage'
import { notifyDocumentUpdated } from '@/app/actions/notifications'

export const MAX_DOCUMENT_SIZE_BYTES = 15 * 1024 * 1024

interface ReplaceRejectedDocumentParams {
  documentId: number | string
  arrivalId: number | string
  documentType: string
  shipName: string
  previousFileUrl?: string | null
  file: File
  uploadedByUserId: number
}

/**
 * Replaces the file of a rejected document, resets its approval/rejection history
 * so authorities can review the updated version, and notifies rejecting authorities.
 */
export async function replaceRejectedDocument({
  documentId,
  arrivalId,
  documentType,
  shipName,
  previousFileUrl,
  file,
  uploadedByUserId,
}: ReplaceRejectedDocumentParams) {
  const fileBuffer = Buffer.from(await file.arrayBuffer())
  const filePath = await saveFileToDisk(arrivalId, documentType, file.name, fileBuffer)

  // Find authorities who rejected this document before clearing approvals
  const rejectingApprovals = await sql`
    SELECT DISTINCT approved_by
    FROM document_approvals
    WHERE document_id = ${documentId}
      AND approved = false
      AND approved_by IS NOT NULL
  `

  // Update the existing document row with the new file
  await sql`
    UPDATE documents
    SET
      file_name = ${file.name},
      file_url = ${filePath},
      file_data = NULL,
      file_size = ${file.size},
      mime_type = ${file.type || 'application/pdf'},
      uploaded_by = ${uploadedByUserId},
      uploaded_at = CURRENT_TIMESTAMP
    WHERE id = ${documentId}
  `

  // Clear previous approvals/rejections so the updated document goes back to review
  await sql`
    DELETE FROM document_approvals
    WHERE document_id = ${documentId}
  `

  // Best-effort cleanup of the old file on disk
  if (previousFileUrl && previousFileUrl !== filePath) {
    try {
      await fs.unlink(previousFileUrl)
    } catch {
      // Ignore if old file no longer exists on disk
    }
  }

  // Notify authorities who previously rejected this document
  const notifiedUserIds = new Set<number>()
  for (const row of rejectingApprovals) {
    const authorityId = Number(row.approved_by)
    if (authorityId && !notifiedUserIds.has(authorityId)) {
      notifiedUserIds.add(authorityId)
      await notifyDocumentUpdated(
        Number(arrivalId),
        file.name || documentType,
        shipName || 'Buque',
        authorityId
      )
    }
  }

  revalidatePath('/dashboard')
  revalidatePath('/dashboard/documents')
  revalidatePath('/dashboard/approvals')
  revalidatePath(`/dashboard/arrivals/view/${arrivalId}`)

  return {
    id: Number(documentId),
    file_name: file.name,
    document_type: documentType,
  }
}
