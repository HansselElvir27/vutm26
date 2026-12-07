import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@/lib/db'
import { getSession } from '@/lib/auth'
import fs from 'fs/promises'
import { MAX_DOCUMENT_SIZE_BYTES, replaceRejectedDocument } from '@/lib/document-replacement'

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getSession()
  
  if (!session) {
    return NextResponse.json({ error: 'No autorizado' }, { status: 401 })
  }

  const { id } = await params

  try {
    const result = await sql`
      SELECT 
        d.file_name,
        d.file_url,
        d.file_data,
        d.mime_type,
        d.arrival_id,
        a.created_by,
        a.port_of_arrival
      FROM documents d
      JOIN arrivals a ON d.arrival_id = a.id
      WHERE d.id = ${id}
    `

    if (result.length === 0) {
      return NextResponse.json({ error: 'Documento no encontrado' }, { status: 404 })
    }

    const doc = result[0]

    // Check authorization - user must be owner, authority for the port, oficial_cim, marina_mercante, or admin
    const isOwner = Number(doc.created_by) === Number(session.user.id)
    const isAdmin = session.user.role === 'admin'
    const isOficialCim = session.user.role === 'oficial_cim'
    const isMarinaMercante = session.user.role === 'marina_mercante'
    const isAuthorityForPort = session.user.assigned_port === doc.port_of_arrival
    const isNaviera = session.user.role === 'naviera'

    if (!isOwner && !isAdmin && !isOficialCim && !isMarinaMercante && !isAuthorityForPort && !isNaviera) {
      return NextResponse.json({ error: 'No autorizado' }, { status: 403 })
    }

    // Check if download is requested
    const { searchParams } = new URL(request.url)
    const isDownload = searchParams.get('download') === 'true'

    // Load file buffer from disk if path exists, otherwise fall back to DB base64 data
    let fileBuffer: Buffer

    if (doc.file_url) {
      try {
        fileBuffer = await fs.readFile(doc.file_url)
      } catch {
        // Archivo no encontrado en disco — intentar fallback en BD
        if (doc.file_data) {
          fileBuffer = Buffer.from(doc.file_data, 'base64')
        } else {
          return NextResponse.json({ error: 'Archivo no disponible' }, { status: 404 })
        }
      }
    } else if (doc.file_data) {
      fileBuffer = Buffer.from(doc.file_data, 'base64')
    } else {
      return NextResponse.json({ error: 'Archivo no disponible' }, { status: 404 })
    }
    
    // Return file with appropriate headers
    const disposition = isDownload ? 'attachment' : 'inline'
    return new NextResponse(fileBuffer, {
      headers: {
        'Content-Type': doc.mime_type || 'application/pdf',
        'Content-Disposition': `${disposition}; filename="${doc.file_name}"`,
        'Content-Length': fileBuffer.length.toString(),
      },
    })
  } catch (error) {
    console.error('Error fetching document:', error)
    return NextResponse.json({ error: 'Error al obtener el documento' }, { status: 500 })
  }
}

export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getSession()

  if (!session) {
    return NextResponse.json({ error: 'No autorizado' }, { status: 401 })
  }

  const { id } = await params

  try {
    const formData = await request.formData()
    const file = formData.get('file') as File | null

    if (!file || file.size === 0) {
      return NextResponse.json({ error: 'Debe seleccionar un archivo válido' }, { status: 400 })
    }

    if (file.size > MAX_DOCUMENT_SIZE_BYTES) {
      return NextResponse.json({ error: 'El archivo no debe exceder los 15MB' }, { status: 400 })
    }

    const result = await sql`
      SELECT
        d.id,
        d.document_type,
        d.file_url,
        d.arrival_id,
        a.created_by,
        a.ship_name,
        a.status as arrival_status
      FROM documents d
      JOIN arrivals a ON d.arrival_id = a.id
      WHERE d.id = ${id}
    `

    if (result.length === 0) {
      return NextResponse.json({ error: 'Documento no encontrado' }, { status: 404 })
    }

    const doc = result[0]
    const isOwner = Number(doc.created_by) === Number(session.user.id)
    const isAdmin = session.user.role === 'admin'

    if (!isOwner && !isAdmin) {
      return NextResponse.json(
        { error: 'Solo la naviera propietaria o un administrador pueden actualizar este documento' },
        { status: 403 }
      )
    }

    if (!isAdmin && ['zarpe_approved', 'completed'].includes(doc.arrival_status)) {
      return NextResponse.json(
        { error: 'No se pueden modificar documentos de un arribo finalizado' },
        { status: 400 }
      )
    }

    const rejections = await sql`
      SELECT id
      FROM document_approvals
      WHERE document_id = ${id}
        AND approved = false
      LIMIT 1
    `

    if (rejections.length === 0) {
      return NextResponse.json(
        { error: 'Solo se pueden actualizar documentos que hayan sido rechazados' },
        { status: 400 }
      )
    }

    const updatedDocument = await replaceRejectedDocument({
      documentId: doc.id,
      arrivalId: doc.arrival_id,
      documentType: doc.document_type,
      shipName: doc.ship_name,
      previousFileUrl: doc.file_url,
      file,
      uploadedByUserId: session.user.id,
    })

    return NextResponse.json({
      success: true,
      document: updatedDocument,
    })
  } catch (error) {
    console.error('Error updating rejected document:', error)
    return NextResponse.json({ error: 'Error al actualizar el documento' }, { status: 500 })
  }
}
