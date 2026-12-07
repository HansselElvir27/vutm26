import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@/lib/db'
import { getSession } from '@/lib/auth'
import { saveFileToDisk } from '@/lib/file-storage'
import { MAX_DOCUMENT_SIZE_BYTES, replaceRejectedDocument } from '@/lib/document-replacement'

export async function POST(request: NextRequest) {
  const session = await getSession()
  
  if (!session) {
    return NextResponse.json({ error: 'No autorizado' }, { status: 401 })
  }

  try {
    const formData = await request.formData()
    const file = formData.get('file') as File
    const documentType = formData.get('document_type') as string
    const arrivalId = formData.get('arrival_id') as string

    if (!file || !documentType || !arrivalId) {
      return NextResponse.json({ error: 'Campos requeridos faltantes' }, { status: 400 })
    }

    if (file.size > MAX_DOCUMENT_SIZE_BYTES) {
      return NextResponse.json({ error: 'El archivo no debe exceder los 15MB' }, { status: 400 })
    }

    // Verify arrival exists and user has access
    const arrival = await sql`
      SELECT * FROM arrivals WHERE id = ${arrivalId}
    `

    if (arrival.length === 0) {
      return NextResponse.json({ error: 'Arribo no encontrado' }, { status: 404 })
    }

    const isOwner = Number(arrival[0].created_by) === Number(session.user.id)
    const isAuthority = ['capitan_puerto', 'aduanas', 'migracion', 'salud', 'senassa', 'admin'].includes(session.user.role)

    if (!isOwner && !isAuthority) {
      return NextResponse.json({ error: 'No tiene permiso para subir documentos a este arribo' }, { status: 403 })
    }

    // Verify if this document type has already been uploaded for this arrival
    const existingDoc = await sql`
      SELECT id, document_type, file_url FROM documents 
      WHERE arrival_id = ${arrivalId} 
        AND UPPER(document_type) = UPPER(${documentType})
      LIMIT 1
    `

    if (existingDoc.length > 0) {
      const rejections = await sql`
        SELECT id FROM document_approvals
        WHERE document_id = ${existingDoc[0].id}
          AND approved = false
        LIMIT 1
      `

      if (rejections.length > 0 && (isOwner || session.user.role === 'admin')) {
        const updatedDocument = await replaceRejectedDocument({
          documentId: existingDoc[0].id,
          arrivalId,
          documentType: existingDoc[0].document_type || documentType,
          shipName: arrival[0].ship_name,
          previousFileUrl: existingDoc[0].file_url,
          file,
          uploadedByUserId: session.user.id,
        })

        return NextResponse.json({
          success: true,
          replaced: true,
          document: updatedDocument,
        })
      }

      return NextResponse.json({ 
        error: `El documento de tipo "${documentType}" ya ha sido subido para este arribo` 
      }, { status: 400 })
    }

    // Save file to disk
    const fileBuffer = Buffer.from(await file.arrayBuffer())
    const filePath = await saveFileToDisk(arrivalId, documentType, file.name, fileBuffer)

    // Insert document referencing the disk path
    const result = await sql`
      INSERT INTO documents (arrival_id, document_type, file_name, file_url, file_data, file_size, mime_type, uploaded_by)
      VALUES (${arrivalId}, ${documentType}, ${file.name}, ${filePath}, NULL, ${file.size}, ${file.type || 'application/pdf'}, ${session.user.id})
      RETURNING id
    `

    return NextResponse.json({ 
      success: true, 
      document: {
        id: result[0].id,
        file_name: file.name,
        document_type: documentType,
      }
    })

  } catch (error) {
    console.error('Document upload error:', error)
    return NextResponse.json({ error: 'Error al subir documento' }, { status: 500 })
  }
}
