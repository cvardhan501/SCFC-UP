const mongoose = require('mongoose');

function normalizeCategoryName(name) {
  return String(name || '').trim().replace(/\s+/g, ' ').toLowerCase();
}

const CourseCategorySchema = new mongoose.Schema({
  name: {
    type: String,
    required: true,
    trim: true,
    maxlength: 80
  },
  normalizedName: {
    type: String,
    required: true,
    unique: true,
    index: true,
    trim: true
  },
  description: {
    type: String,
    default: '',
    trim: true,
    maxlength: 400
  },
  requiredCredits: {
    type: Number,
    default: 0,
    min: 0,
    max: 100
  },
  isActive: {
    type: Boolean,
    default: true,
    index: true
  },
  isSystem: {
    type: Boolean,
    default: false
  }
}, {
  timestamps: true
});

const CourseCategory = mongoose.models.CourseCategory || mongoose.model('CourseCategory', CourseCategorySchema);

module.exports = CourseCategory;
module.exports.normalizeCategoryName = normalizeCategoryName;
