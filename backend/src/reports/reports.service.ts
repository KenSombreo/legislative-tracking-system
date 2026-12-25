import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { LegislativeDocument } from '../legislation/schemas/legislative-document.schema';
import { DocumentType } from '../common/config/legislation-fields.config';
import { termFilter, termLabel } from '../common/config/sb-terms.config';

const PENDING_STATUSES = ['PENDING', 'FOR_REVIEW', 'DRAFT'];
const APPROVED_STATUSES = ['APPROVED', 'ENACTED', 'ADOPTED'];
const ARCHIVED_STATUSES = ['ARCHIVED'];
// Uploads still waiting for (or refused) admin approval are not part of the official record.
const APPROVED_ONLY = { approvalStatus: { $nin: ['PENDING', 'REJECTED'] } };

@Injectable()
export class ReportsService {
  constructor(
    @InjectModel(LegislativeDocument.name) private docModel: Model<LegislativeDocument>,
  ) {}

  async summary(year?: number) {
    const match: any = { ...APPROVED_ONLY };
    if (year) match.year = year;

    const [total, ordinances, resolutions, appropriations, statusBuckets] = await Promise.all([
      this.docModel.countDocuments(match).exec(),
      this.docModel.countDocuments({ ...match, documentType: DocumentType.ORDINANCE }).exec(),
      this.docModel.countDocuments({ ...match, documentType: DocumentType.RESOLUTION }).exec(),
      this.docModel.countDocuments({ ...match, documentType: DocumentType.APPROPRIATION_ORDINANCE }).exec(),
      this.docModel.aggregate([
        { $match: match },
        { $group: { _id: '$status', count: { $sum: 1 } } },
      ]).exec(),
    ]);

    let pending = 0, approved = 0, archived = 0;
    for (const bucket of statusBuckets) {
      const status = (bucket._id || '').toString().toUpperCase();
      if (PENDING_STATUSES.includes(status)) pending += bucket.count;
      else if (APPROVED_STATUSES.includes(status)) approved += bucket.count;
      else if (ARCHIVED_STATUSES.includes(status)) archived += bucket.count;
    }

    return {
      total,
      ordinances,
      resolutions,
      appropriationOrdinances: appropriations,
      pending,
      approved,
      archived,
    };
  }

  async byYear() {
    return this.docModel.aggregate([
      { $match: APPROVED_ONLY },
      { $group: { _id: '$year', count: { $sum: 1 } } },
      { $sort: { _id: -1 } },
    ]).exec();
  }

  async byStatus() {
    return this.docModel.aggregate([
      { $match: APPROVED_ONLY },
      { $group: { _id: '$status', count: { $sum: 1 } } },
      { $sort: { count: -1 } },
    ]).exec();
  }

  // Ordinances "for development" are those tagged with a PDP pillar. Counts are by series year and/or SB term;
  // the frontend groups PDP items into pillars and lists every barangay, including those with none.
  async development(year?: number, term?: string) {
    const match: any = { ...APPROVED_ONLY, documentType: DocumentType.ORDINANCE };
    if (year) match.year = year;
    if (term) Object.assign(match, termFilter(term));
    const isDevelopment = { $gt: [{ $strLenCP: { $ifNull: ['$pdpPillar', ''] } }, 0] };

    const [totals, byPdpItem, byBarangay] = await Promise.all([
      this.docModel.aggregate([
        { $match: match },
        { $group: { _id: null, total: { $sum: 1 }, development: { $sum: { $cond: [isDevelopment, 1, 0] } } } },
      ]).exec(),
      this.docModel.aggregate([
        { $match: { ...match, pdpPillar: { $nin: [null, ''] } } },
        { $group: { _id: '$pdpPillar', count: { $sum: 1 } } },
        { $sort: { count: -1 } },
      ]).exec(),
      this.docModel.aggregate([
        { $match: match },
        {
          $group: {
            _id: { $ifNull: ['$barangay', null] },
            total: { $sum: 1 },
            development: { $sum: { $cond: [isDevelopment, 1, 0] } },
          },
        },
      ]).exec(),
    ]);

    return {
      year: year ?? null,
      term: term ? { id: term, label: termLabel(term) } : null,
      total: totals[0]?.total ?? 0,
      development: totals[0]?.development ?? 0,
      byPdpItem: byPdpItem.map((b) => ({ name: b._id as string, count: b.count as number })),
      byBarangay: byBarangay.map((b) => ({
        barangay: (b._id as string | null) || null,
        total: b.total as number,
        development: b.development as number,
      })),
      generatedAt: new Date(),
    };
  }

  async byClassification() {
    return this.docModel.aggregate([
      { $match: APPROVED_ONLY },
      { $group: { _id: '$classification', count: { $sum: 1 } } },
      { $sort: { count: -1 } },
    ]).exec();
  }
}
